import { promises as fs } from 'fs'
import path from 'path'
import { randomUUID } from 'node:crypto'
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3'
import { config } from './config.js'

// オブジェクトストレージ抽象化層。
//
// 本番は AWS の S3 だが、アプリはクラウド固有の機能に依存しない方針（#139）なので、config.ts と同じ思想で
// 差し替え可能にしておく。呼び出し側（services/reportsService.ts 等）は
// StorageAdapter インターフェースのみに依存し、具体的な保存先を意識しない。
// 実装は local（ローカルディスク）と s3（S3 互換 API — #21）。別の保存先を足すときは createStorage() に case を足す。

export interface StorageAdapter {
  put(key: string, data: Buffer, contentType: string): Promise<void>
  get(key: string): Promise<Buffer>
  exists(key: string): Promise<boolean>
  list(prefix: string): Promise<string[]>
  delete(key: string): Promise<void>
}

/**
 * ローカルディスクへの保存実装（デフォルト・唯一の実装）。
 * key はスラッシュ区切りの論理パス（例: reports/demo-hotel-001/2026-7.xlsx）。
 */
export class LocalDiskStorage implements StorageAdapter {
  constructor(private readonly baseDir: string) {}

  // レポート程度の書き込みはすぐ終わる。進行中のものを消さないよう、1日止まっているものだけを掃除する
  private static readonly temporaryRetentionMs = 24 * 3600_000

  private async pruneTemporaryFiles(temporaryDir: string): Promise<void> {
    const entries = await fs.readdir(temporaryDir, { withFileTypes: true }).catch(() => [])
    const cutoff = Date.now() - LocalDiskStorage.temporaryRetentionMs
    await Promise.all(entries.map(async (entry) => {
      if (!entry.isFile() || !/^\d+\.[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(entry.name)) return
      const filePath = path.join(temporaryDir, entry.name)
      try {
        const info = await fs.stat(filePath)
        if (info.mtimeMs < cutoff) await fs.rm(filePath, { force: true })
      } catch {
        // 掃除は保存本体を止めない
      }
    }))
  }

  private resolveKeyPath(key: string): string {
    // パストラバーサル対策: 論理キーが baseDir の外に出ないことを保証する
    const resolved = path.resolve(this.baseDir, key)
    const normalizedBase = path.resolve(this.baseDir) + path.sep
    if (!resolved.startsWith(normalizedBase)) {
      throw new Error(`不正なストレージキーです: ${key}`)
    }
    return resolved
  }

  async put(key: string, data: Buffer, _contentType: string): Promise<void> {
    const filePath = this.resolveKeyPath(key)
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    // 同じレポートを2人が同時に作っても、読む側に truncate 直後や書きかけの
    // ファイルを見せない。保存キーの一覧に混ざらない専用の仮置き場へ書き切ってから、
    // 同じファイルシステムの中で rename する
    const temporaryDir = path.join(path.resolve(this.baseDir), '.tmp')
    await fs.mkdir(temporaryDir, { recursive: true })
    await this.pruneTemporaryFiles(temporaryDir)
    const temporaryPath = path.join(temporaryDir, `${process.pid}.${randomUUID()}`)
    try {
      await fs.writeFile(temporaryPath, data)
      await fs.rename(temporaryPath, filePath)
    } catch (error) {
      await fs.rm(temporaryPath, { force: true }).catch(() => {})
      throw error
    }
  }

  async get(key: string): Promise<Buffer> {
    return fs.readFile(this.resolveKeyPath(key))
  }

  async exists(key: string): Promise<boolean> {
    try {
      await fs.access(this.resolveKeyPath(key))
      return true
    } catch {
      return false
    }
  }

  async list(prefix: string): Promise<string[]> {
    const resolvedPrefix = this.resolveKeyPath(prefix)
    const startDir = path.dirname(resolvedPrefix)
    const keys: string[] = []
    const walk = async (directory: string): Promise<void> => {
      let entries
      try {
        entries = await fs.readdir(directory, { withFileTypes: true })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
      }
      for (const entry of entries) {
        const fullPath = path.join(directory, entry.name)
        if (entry.isDirectory()) {
          await walk(fullPath)
        } else if (entry.isFile()) {
          const key = path.relative(path.resolve(this.baseDir), fullPath).split(path.sep).join('/')
          if (key.startsWith(prefix)) keys.push(key)
        }
      }
    }
    await walk(startDir)
    return keys.sort()
  }

  async delete(key: string): Promise<void> {
    await fs.rm(this.resolveKeyPath(key), { force: true })
  }
}

/**
 * S3 互換 API への保存実装（#21）。AWS S3・Cloudflare R2・GCS の相互運用 API・MinIO で動く。
 * S3 互換の基本操作（Put / Get / Head / List / Delete）だけを使い、クラウド固有の機能には依存しない。
 */
export class S3CompatibleStorage implements StorageAdapter {
  constructor(
    private readonly client: Pick<S3Client, 'send'>,
    private readonly bucket: string,
    private readonly keyPrefix = ''
  ) {}

  private objectKey(key: string): string {
    // ローカル実装と同じく、論理キーに親ディレクトリへの参照や先頭のスラッシュを許さない
    if (key.split('/').some((part) => part === '..' || part === '')) {
      throw new Error(`不正なストレージキーです: ${key}`)
    }
    return `${this.keyPrefix}${key}`
  }

  private objectPrefix(prefix: string): string {
    // list の接頭辞はディレクトリ末尾の `/` を許す。先頭・途中の空要素と `..` は許さない
    const parts = prefix.split('/')
    if (parts.some((part, index) => part === '..' || (part === '' && index < parts.length - 1))) {
      throw new Error(`不正なストレージキーです: ${prefix}`)
    }
    return `${this.keyPrefix}${prefix}`
  }

  async put(key: string, data: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({ Bucket: this.bucket, Key: this.objectKey(key), Body: data, ContentType: contentType })
    )
  }

  async get(key: string): Promise<Buffer> {
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.objectKey(key) }))
    if (!res.Body) throw new Error(`オブジェクトの中身がありません: ${key}`)
    return Buffer.from(await res.Body.transformToByteArray())
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: this.objectKey(key) }))
      return true
    } catch (error) {
      // 存在しないときは 404（NotFound）。権限不足など他のエラーは握りつぶさずに投げる
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
      if (status === 404) return false
      throw error
    }
  }

  async list(prefix: string): Promise<string[]> {
    const keys: string[] = []
    let continuationToken: string | undefined
    do {
      const response = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: this.objectPrefix(prefix),
          ContinuationToken: continuationToken,
        })
      )
      for (const object of response.Contents ?? []) {
        if (object.Key?.startsWith(this.keyPrefix)) keys.push(object.Key.slice(this.keyPrefix.length))
      }
      continuationToken = response.NextContinuationToken
    } while (continuationToken)
    return keys
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: this.objectKey(key) }))
  }
}

/**
 * S3 クライアントの設定を組み立てる（#139）。
 * アクセスキーが無ければ credentials を渡さず、SDK の既定の認証情報（ECS のタスクロールなど）に任せる。
 * リージョンは、エンドポイント（R2・GCS・MinIO）を指定したときだけ auto を既定にする。
 */
export function buildS3ClientConfig(s3: {
  region?: string
  endpoint?: string
  forcePathStyle: boolean
  accessKeyId?: string
  secretAccessKey?: string
}): S3ClientConfig {
  return {
    region: s3.region ?? (s3.endpoint ? 'auto' : undefined),
    forcePathStyle: s3.forcePathStyle,
    ...(s3.accessKeyId && s3.secretAccessKey
      ? { credentials: { accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey } }
      : {}),
    ...(s3.endpoint ? { endpoint: s3.endpoint } : {}),
  }
}

function createStorage(): StorageAdapter {
  const baseDir = path.isAbsolute(config.STORAGE_LOCAL_DIR)
    ? config.STORAGE_LOCAL_DIR
    : path.resolve(process.cwd(), config.STORAGE_LOCAL_DIR)

  switch (config.STORAGE_DRIVER) {
    case 'local':
      return new LocalDiskStorage(baseDir)
    case 's3': {
      // 必須項目（バケット・AWS でのリージョン・キーの組）は config の superRefine で検証済み
      const clientConfig = buildS3ClientConfig({
        region: config.S3_REGION,
        endpoint: config.S3_ENDPOINT,
        forcePathStyle: config.S3_FORCE_PATH_STYLE,
        accessKeyId: config.S3_ACCESS_KEY_ID,
        secretAccessKey: config.S3_SECRET_ACCESS_KEY,
      })
      return new S3CompatibleStorage(new S3Client(clientConfig), config.S3_BUCKET!, config.S3_KEY_PREFIX)
    }
    default: {
      const exhaustiveCheck: never = config.STORAGE_DRIVER
      throw new Error(`未対応の STORAGE_DRIVER です: ${exhaustiveCheck}`)
    }
  }
}

export const storage: StorageAdapter = createStorage()

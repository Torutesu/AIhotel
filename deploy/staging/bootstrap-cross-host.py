"""Prepare a disposable host from a copied EBS volume, never the source volume."""
import json
import pathlib
import shutil
import subprocess
import sys

volume = sys.argv[1]
assert volume.startswith('vol-') and volume != 'vol-0a9289a79001e5a44'
blocks = json.loads(subprocess.check_output(['lsblk', '-J', '-p', '-o', 'NAME,SERIAL,FSTYPE,LABEL,MOUNTPOINTS'], text=True))['blockdevices']
disks = [d for d in blocks if (d.get('serial') or '').replace('-', '') == volume.replace('-', '')]
assert len(disks) == 1
parts = [p for p in disks[0].get('children', []) if p.get('fstype') == 'ext4' and p.get('label') == 'cloudimg-rootfs' and not any(p.get('mountpoints', []))]
assert len(parts) == 1
mount = pathlib.Path('/mnt/qa-backup')
mount.mkdir(exist_ok=True)
subprocess.run(['mount', '-o', 'ro,noload', parts[0]['name'], str(mount)], check=True)
assert (mount / 'var/tmp/revest-cross-host-qa-20261211/database.dump').is_file()
assert not pathlib.Path('/opt/revest').exists()
subprocess.run(['cp', '-a', str(mount / 'opt/revest'), '/opt/revest'], check=True)
node = mount / 'usr/local/bin/node'
assert node.is_file() and not node.is_symlink()
shutil.copy2(node, '/usr/local/bin/node')
print('Read-only backup mounted; application artifacts copied', flush=True)
cli = next(pathlib.Path('/opt/revest/node_modules/.pnpm').glob('playwright@*/node_modules/playwright/cli.js'))
subprocess.run(['/usr/local/bin/node', str(cli), 'install', '--with-deps', 'chromium'], check=True)
print('Browser runtime ready', flush=True)

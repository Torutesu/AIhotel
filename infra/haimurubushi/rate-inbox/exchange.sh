#!/bin/bash
# Run in a disposable systemd sandbox. Only exchange JSON blobs, never check out remote code.
set -euo pipefail
umask 077
cd "$(mktemp -d)"
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
export GIT_SSH_COMMAND="ssh -F /dev/null -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/usr/local/lib/revest/rate-inbox/known_hosts -i $CREDENTIALS_DIRECTORY/identity -o ConnectTimeout=10 -p 443"
url=git@ssh.github.com:Torutesu/revest-rate-inbox-hm.git
git init --bare -q
git -c fetch.fsckObjects=true fetch -q --depth=1 --no-tags "$url" refs/heads/main
case "$1" in
  plan)
    git read-tree FETCH_HEAD
    blob=$(git hash-object -w --stdin)
    git update-index --add --cacheinfo "100644,$blob,request.json"
    tree=$(git write-tree)
    commit=$(git -c user.name="Rate planner" -c user.email="planner@localhost" commit-tree "$tree" -p FETCH_HEAD -m "Refresh open dates")
    git push -q "$url" "$commit:refs/heads/main"
    ;;
  receive)
    [[ $2 =~ ^[0-9]{8}(-seawood)?$ ]]
    path="FETCH_HEAD:results/$2.json"
    [[ $(git cat-file -t "$path") == blob && $(git cat-file -s "$path") -le 32768 ]]
    git cat-file blob "$path"
    ;;
  *) exit 2;;
esac

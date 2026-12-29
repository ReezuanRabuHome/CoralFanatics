#!/usr/bin/env bash
# The shop's own certificates for Cloudflare Authenticated Origin Pulls: Cloudflare shows the client certificate to the
# droplet, and Caddy lets in only connections that carry it (deploy/Caddyfile, CF_ORIGIN_PULL). Run on your own
# computer (Git Bash on Windows), never on the server, with a new folder outside the repository:
#   bash deploy/origin-pull-cert.sh ~/coralfanatics-origin-pull
# It writes three files (steps: docs/runbooks/origin-pull.md):
#   ca.pem                     goes on the server as deploy/origin-pull/ca.pem; not a secret
#   cloudflare-client.pem      pasted into Cloudflare with its key
#   cloudflare-client-key.pem  SECRET: whoever has it can pass Caddy's check
# The CA's own key is deleted at the end, so nobody can sign another certificate with it. Both last ten years; a
# renewal makes a new set and trusts both for a while.
set -euo pipefail
umask 077

DAYS=3650
die() {
  echo "origin-pull-cert: $1" >&2
  exit 1
}

[ $# -eq 1 ] || die "give one folder to write to, for example: bash deploy/origin-pull-cert.sh ~/coralfanatics-origin-pull"
command -v openssl >/dev/null || die "openssl isn't installed"

repo="$(cd "$(dirname "$0")/.." && pwd -P)"
parent="$(cd "$(dirname "$1")" 2>/dev/null && pwd -P)" || die "the folder above $1 doesn't exist"
case "$parent/" in
  "$repo"/*) die "$1 is inside the repository: choose a folder outside it, so the key can never be committed" ;;
esac
out="$parent/$(basename "$1")"
for f in ca.pem cloudflare-client.pem cloudflare-client-key.pem; do
  [ ! -e "$out/$f" ] || die "$out/$f is already there: choose a new folder"
done
mkdir -p "$out"
cd "$out"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Settings files instead of -subj: Git Bash rewrites arguments that start with "/".
cat > "$work/ca.cnf" <<'CNF'
[req]
prompt = no
distinguished_name = dn
x509_extensions = ext
[dn]
O = Coral Fanatics
CN = Coral Fanatics origin pull CA
[ext]
basicConstraints = critical, CA:TRUE, pathlen:0
keyUsage = critical, keyCertSign
subjectKeyIdentifier = hash
CNF
cat > "$work/client.cnf" <<'CNF'
[req]
prompt = no
distinguished_name = dn
[dn]
O = Coral Fanatics
CN = coralfanatics.com.sg
[ext]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = clientAuth
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
CNF

quiet() { "$@" 2> "$work/log" || { cat "$work/log" >&2; die "openssl failed"; }; }
# The CA lasts a day longer than the certificate it signs.
quiet openssl req -x509 -newkey rsa:4096 -nodes -sha256 -days $((DAYS + 1)) -config "$work/ca.cnf" -keyout "$work/ca-key.pem" -out "$work/ca.pem"
quiet openssl req -new -newkey rsa:4096 -nodes -sha256 -config "$work/client.cnf" -keyout "$work/client-key.pem" -out "$work/client.csr"
quiet openssl x509 -req -sha256 -days "$DAYS" -in "$work/client.csr" -CA "$work/ca.pem" -CAkey "$work/ca-key.pem" \
  -CAcreateserial -extfile "$work/client.cnf" -extensions ext -out "$work/client.pem"
quiet openssl verify -purpose sslclient -CAfile "$work/ca.pem" "$work/client.pem" > /dev/null

cp "$work/ca.pem" ca.pem
cp "$work/client.pem" cloudflare-client.pem
cp "$work/client-key.pem" cloudflare-client-key.pem

echo "Written to $out:"
echo "  ca.pem                     for the server"
echo "  cloudflare-client.pem      for Cloudflare"
echo "  cloudflare-client-key.pem  for Cloudflare (secret: password manager, then delete this copy)"
echo "Runs out on: $(openssl x509 -in cloudflare-client.pem -noout -enddate | cut -d= -f2)"

set -eu
umask 077
rm -f /tmp/mongo-keyfile
printf '%s' "$MONGO_INITDB_ROOT_PASSWORD" | sha256sum | cut -c1-64 > /tmp/mongo-keyfile
chown mongodb:mongodb /tmp/mongo-keyfile
mkdir -p /tmp/koala-bin
cat > /tmp/koala-bin/mongod <<'WRAPPER'
#!/bin/sh
case " $* " in
  *" --fork "*)
    exec 9>/tmp/koala-mongod-init.lock
    flock 9
    exec /usr/bin/mongod "$@"
    ;;
  *" --shutdown "*)
    /usr/bin/mongod "$@" || exit
    exec flock /tmp/koala-mongod-init.lock true
    ;;
esac
exec /usr/bin/mongod "$@"
WRAPPER
chmod 755 /tmp/koala-bin /tmp/koala-bin/mongod
find -L /data/configdb /data/db ! -user mongodb -exec chown mongodb '{}' +
PATH="/tmp/koala-bin:$PATH" exec gosu mongodb docker-entrypoint.sh mongod --replSet rs0 --keyFile /tmp/mongo-keyfile --bind_ip_all

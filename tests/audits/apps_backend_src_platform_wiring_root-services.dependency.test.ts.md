# Audit: root-services.dependency.test.ts, "Temporal answers only on a network of its own stack" (2026-12-13)

## What failed
Main's integration gate on 124d45b15, backend dependency layer, 2026-12-13 16:03 UTC: provisioning root's services through the
product's own steps stopped at "Mongo, as a replica set": `mongodb exited with 48 (it does not answer: it cannot be reached: connect
ECONNREFUSED 127.0.0.1:20313)`. Every other test of every layer passed. mongod's own words were kept nowhere: the compose step put
the container's last lines only in `StepFailed.tail`, which a failing test does not print.

## The cause
Not the test: root's Mongo itself. The pinned mongo:8.0.38 image's `docker-entrypoint.sh`, with `MONGO_INITDB_ROOT_*` set, makes the
admin user on a temporary `mongod --fork` bound to 127.0.0.1:27017, stops it with `mongod --shutdown` and then execs the real mongod
on 0.0.0.0:27017. In mongod 8.0, `--shutdown` (`shutdownProcessByDBPathPidFile`) sends SIGTERM and returns once the lock file
`mongod.lock` is empty, not once the process is gone; mongod empties its lock just before it exits, while its listening socket is
cancelled but still bound. When that exit is slow, which a loaded machine makes likely, the real mongod's bind meets EADDRINUSE and
it exits 48 ("Error setting up listener … Address already in use").

Proven by forcing the order: a throwaway strace sidecar sharing the container's process namespace held the temporary mongod's exit
5 s after it emptied its lock. Root's compose as it was exited 48 with exactly that error every time; without the hold it started.
Root's real first boot has the same race (Docker restarts the container, and the compose step then says it keeps exiting as it
starts), and the instance chart's Mongo used the same entrypoint.

## How it is now built
- `25bfcd4f9`: root's compose and the instance chart start Mongo through one script, `charts/instance/files/mongo-start.sh`. It puts a
  `mongod` in front of the image's own: on `--fork` it takes a `flock` the forked setup server inherits and holds until it exits; on
  `--shutdown` it runs the real `--shutdown` and then waits on that lock, which the kernel releases only when the setup server's
  process is gone. Everything else passes straight to `/usr/bin/mongod`. No sleep, retry or limit. With the order forced, Mongo now
  starts and listens.
- `eead42507`: a compose service that exits or keeps exiting as it starts says its container's last lines in the step's reason, so
  the next failure of this kind names itself.

## Not proven
The forced-order test is not committed: it needs an strace image built from a distribution and apt, which the rule that outside
images are pinned refuses (on the go-live watchlist). The chart's Mongo is proven by its template test and the shared script's run in
compose; release-live installs and upgrades an instance on a real k3s, which runs it.

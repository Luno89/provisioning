# Live suites: which steps a failure ends the suite at

Owner, 2026-12-13: "the tests should continue on fialure so that you can gather all the failures and fix them all once", and "are you going to audit all the tests to make sure we get a full list of failures when a suite is run?"

Every live suite on the gate lists runs its steps through `tests/lib/live-steps.ts`. An **independent** step is a check against the world the steps before it built: its failure is recorded and the suite goes on. A **dependent** step makes or changes what the steps after it need: its failure ends the suite, naming every step it did not run and why. A step whose half-done failure would leave state a later step sees is dependent, and its row says so. The suite ends with every failure in one list and exits non-zero; `tests/lib/run-live.ts` records the suite under its own name in `tests/test-failures.json`, as before, and each failed step beside it as `tests/<suite>.ts#<id>`.

Steps kept their assertions word for word; only the guard around them changed. A few steps were split where one held both a check and what later steps need (release-live's bootstrap and its hardening, the app's monitoring and its publishing, the final SELinux check), and a few titles that named a value only known at run time now print that value inside the step.

model-live and ovh-live are on neither gate list and are not converted.

| Suite | Steps | Independent | Dependent |
|---|---|---|---|
| release-live | 29 | 11 | 18 |
| mesh-live | 21 | 5 | 16 |
| routing-live | 15 | 5 | 10 |
| root-metrics-live | 9 | 7 | 2 |
| instance-live | 7 | 5 | 2 |
| hardening-live | 8 | 6 | 2 |
| restore-live | 12 | 5 | 7 |
| v1-live | 15 | 7 | 8 |
| browser-live | 5 | 2 | 3 |
| checks-live | 3 | 2 | 1 |
| odoo-release-live | 16 | 7 | 9 |

## release-live (tests/release-live.ts)

29 steps: 11 independent, 18 dependent. A fresh run registers 27 of them; `--from-candidate` registers `resume` in place of `root-bootstrap` through `join-again`. The step that was "root: a disposable AlmaLinux 10 VM… bootstrapped" is split in two here: the bootstrap (dependent) and its hardening, SELinux and Lynis checks (independent). "The machine's cluster had its monitoring…" is split the same way, into the monitoring check (independent) and publishing the app (dependent). The final SELinux checks are split off the rollback. No assertion moved out of its step or changed.

| id | step | class | why |
|---|---|---|---|
| images | the image is built at the release before and at the candidate | dependent | every later step runs these images |
| root-bootstrap | root: a disposable AlmaLinux 10 VM on a lab network, bootstrapped by the real bootstrap.sh in lab mode | dependent | it makes root, its CA and the setup code the steps after it use |
| root-hardening | root keeps its hardening, SELinux denied nothing while bootstrap.sh installed it, and Lynis scores it at or above the floor | independent | it only reads root; the Lynis package it installs touches nothing later steps read |
| root-collector | root's collector hears each of root's services up, and the monitoring accounts may only watch | independent | it reads metrics and tries writes that must be refused; a write let through changes nothing later steps read |
| root-on-previous | root's registry is given the release before's image, and release-watch.sh moves root onto it | dependent | the account, the join and the update all need root on the release before |
| first-account | the first account signs up on root with the setup code, and becomes its admin | dependent | every later step signs in as this account |
| instance-joins | an instance: a second VM joins as the owner's machine, and its agent puts the owner's Koala on it | dependent | it makes the instance every later step works on |
| owner-address | the owner's Koala records the address the owner came from, as root does, never root's own | independent | it reads sessions and cookie attributes only |
| root-ports | from the network, root answers only on SSH, HTTP, HTTPS and the two lab ports | independent | it reads listening ports and knocks; the scanner it leaves in the instance's /tmp is read by nothing |
| project-and-app | the instance holds a project with a repository, a deployed app, and runs code in a sandbox | dependent | the project, repository file and app are used through the upgrade and the rollbacks |
| app-monitoring | the machine's cluster had monitoring before the app, and the app has its probe | independent | it reads the probe, the monitoring release and namespace times only |
| app-published | the app is published at its address through root's Caddy and the edge, a stranger's name gets nothing, and code runs in a sandbox | dependent | publishing the app is what every later "the app answers" needs |
| groups | root routes a group the instance claims to its edge, and stops once the instance lets it go | independent | a group left claimed after a failure is a route under a name no later step asks for |
| nested-addresses | the owner switches to nested addresses, and the app answers at both | independent | later steps ask only the flat address, which must keep answering whether or not nested addresses came up |
| network-policies | the instance's network policies hold on its machine | independent | it only knocks from two throwaway pods; a knocker left behind after a failure is a bare pod nothing later lists (the later checks list deployments and statefulsets) |
| machine-ports | on the machine, Temporal, the gateway and the NodePorts answer only where they should | independent | it only probes ports |
| machine-restarts | the machine restarts and nobody logs in: its agent connects again, and the Koala and app answer again | dependent | a machine that does not come back leaves no instance for anything after |
| join-again | running the join again replaces the machine, keeps its id, and Koala stays on it; the first check-in | dependent | a join half-run leaves the machine's agent and settings in an unknown state, and the check-in sets the instance's baseline for the update |
| resume | the kept rehearsal goes back to before root's update (only with --from-candidate) | dependent | it brings back the VMs every later step uses |
| root-update | update.sh refuses with a workflow in flight and an unsigned tag, then updates root to the candidate; root's split, and the agent the machine runs | dependent | root on the candidate is what the upgrade needs; the split check removes the instance's route file and waits for the backend to write it again, so its failure can leave the instance unreachable |
| instance-upgrades | the instance upgrades itself through the real check-in, from the release before to the candidate | dependent | every candidate step after it needs the instance on the candidate |
| instance-temporal | the instance's own pods reach its Temporal only over TLS with its key's token, and none reaches its internal frontend | independent | it runs a probe in the backend pod that removes itself |
| agent-update | the instance offers its machine the agent it serves, and the agent takes it, keeping the one before | independent | later steps reach the instance through root's Caddy and the mesh and run helm over SSH, none through the agent; the agent's update moves only its own service |
| app-made-private | the app made on the release before still answers anyone; once made private, the edge asks for sign-in; repository, sandbox and check-in on the candidate | dependent | the rollbacks after it ask the app through the edge cookie this step gets |
| updates-held | automatic updates off: root offers a newer release and the instance stays | dependent | the picked-release steps need automatic updates off and root serving the unpullable release |
| pull-fails | the unpullable release picked: the instance rolls itself back, tells root, stays at its addresses | dependent | a rollback that failed leaves the instance off the candidate the next step builds its broken image from |
| crash-rolls-back | a release whose backend crashes is picked: the instance rolls itself back; root serves the candidate again and automatic updates are back on | dependent | the final rollback needs root serving the candidate and automatic updates on |
| both-roll-back | both roll back: update.sh to the release before on root, helm rollback on the instance | dependent | the last state the rehearsal proves; the SELinux check after it reads its whole history |
| root-selinux | root's k3s runs pods confined by SELinux, and SELinux denied root nothing through the whole rehearsal | independent | it only reads root, and nothing runs after it |

## mesh-live (tests/mesh-live.ts)
21 steps: 5 independent, 16 dependent.
| id | step | class | why |
|---|---|---|---|
| koala-placed | the owner's Koala, put on a machine by root's machine command, with k3s, helm and Koala installed | dependent | Later steps need the Koala's mesh address and its Temporal namespace, which it reads. |
| sign-in | the owner signs in to their Koala through root | dependent | Every later request to the Koala uses the session it makes. |
| second-machine-joins | a second machine runs the command from My Machines: it joins the mesh, brings Node.js, lists its agents and runs as a service | dependent | It makes the machine every later step works on. |
| agents-found | the machine shows its agents and its agent is the bundle Koala serves, up to date | dependent | Later steps need the bundle it first ran and when it connected. |
| restart | after the machine restarts, nobody logs in, and it connects again on its own | dependent | Leftover state: a machine that did not come back leaves every later step without it. |
| claude-adapter | Install adapter installs Claude Code's ACP adapter, which the machine then finds | independent | Nothing later uses Claude Code; the agent is replaced next anyway. |
| old-agent-refused | an agent from before machines joined through root cannot reach the Koala and says to run the command again | dependent | Leftover state: it puts an old agent on the machine, which only the next step replaces. |
| join-again | running the command again replaces the machine and puts the current agent back | dependent | Later steps need the machine it joins again as. |
| mismatched-bundle-refused | Koala names a bundle its download does not match; the agent refuses and keeps running | dependent | Leftover state: Koala keeps naming a wrong bundle until the next step re-bundles, and the update step compares against the process it records. |
| session-holds-update | a chat turn holds a session open while the Koala serves a newer agent; the agent waits | dependent | Leftover state: a failure can leave the machine's connection cut by iptables and the session held. |
| updates-when-idle | the run is terminated; the machine closes the session, updates itself and comes back on the newer agent | dependent | Later steps need the agent it updates to and the way to ask the Koala's Temporal. |
| worker-through-gateway | the machine's worker reaches the Koala's Temporal through the gateway, never Temporal itself | independent | Reads reachability, the journal and Temporal's task queue only. |
| chat-on-machine | a chat on the machine's agent runs over the mesh, the large message offloaded, the next turn continuing the session | independent | Its conversation is seen by no later step. |
| k3s-stopped | the join installed k3s stopped, and the Koala keeps its cluster as stopped | independent | Reads the unit's state and the Koala's cluster record only. |
| app-on-machine | an app deployed to the machine's cluster starts its k3s, and its ingress answers over the mesh | dependent | Later steps read, stop and destroy books. |
| collectors-and-alerts | the machine keeps only collectors; the Koala reads books and alerts when it stops answering | independent | Books scaled to 0 by a failure is seen by no later check, and the destroy step removes it either way. |
| offline-deploy-waits | with the machine offline, a deploy waits and Needs attention says so | dependent | Leftover state: it stops the machine's agent; later steps need notes and the agent running. |
| destroy-stops-k3s | destroying the apps stops k3s once nothing is left | dependent | The reachability matrix and the removal expect the machine's cluster stopped. |
| kept-apart | someone else's machine on the mesh reaches neither of the owner's, and neither reaches it | dependent | Leftover state: a failure leaves the other person's user and node in Headscale, which world A's check at the end would see. |
| machine-removed | removing the machine takes it off the mesh, stops its agent and uninstalls its k3s | dependent | The put-back expects the machine gone. |
| put-back | mesh puts back the agent bundle it served before, and world A is as the next suite expects | dependent | The last step: it hands world A on. |

## routing-live (tests/routing-live.ts)
15 steps: 5 independent, 10 dependent.
| id | step | class | why |
|---|---|---|---|
| root-on-mesh | root is on its own mesh, and its Caddy answers a name nobody has with nothing | independent | Reads root's mesh address and asks Caddy; changes nothing. |
| name-check | someone with no Koala yet picks a name: a dashed one and a kept one are refused; the owner's is theirs | independent | Its newcomer account, if left behind by a failure, is read by no later step. |
| koala-on-machine | the owner's machine holds their Koala | dependent | Later steps deploy onto the cluster it names. |
| through-caddy | the instance answers through root's Caddy, over the mesh | dependent | Every later step reaches the instance through this route. |
| sign-in | signing in at root lands on the instance at its own address | dependent | Every later instance request uses the session it makes. |
| owner-email | the instance emails its owner through root, only to the owner's address | independent | One email to the owner; the later mail step waits for different subjects, and the put-back clears the mailbox. |
| deploy-books | an app deployed on the instance's own cluster is published at its flat address | dependent | Later steps use books and its deployment id. Its title named the cluster, now in a note. |
| monitoring-then-exposed | the instance's cluster got monitoring before the app, and the app has its probe in its namespace | dependent | It also exposes books, which every later edge check needs. Its title named the namespace, now in a note. |
| private-by-default | the exposed app is private by default, OAuth Bearer works and revokes, and public opt-in works | dependent | It makes the flat edge cookie that later steps use, and failing between opening and relocking leaves books public. |
| group-routing | root routes a group the instance claims to its edge, and frees it when let go | independent | A claimed group left behind by a failure adds a matcher no later step reads; the world is torn down after any failure. |
| nested-addresses | the owner switches to nested addresses, and both addresses answer | dependent | Leftover state: a half-done switch leaves addresses issuing or nested, which later steps reaching the instance's addresses would see. |
| connection-gone-mail | root tells the owner when their instance's connection is gone, and once when it is back | dependent | Leftover state: it scales the instance's backend to 0, and a failure before it scales back leaves the instance down for every later step. |
| root-down-attention | the instance shows root not answering under Needs attention, and clears it once root answers | dependent | Leftover state: it stops root's backend, and a failure before it starts again leaves root down. |
| sign-out-everywhere | signing out everywhere at root ends the instance's session and revokes API clients | independent | The put-back signs the owner in again by itself, so the session this ends is not needed later. |
| put-back | routing puts back what it changed, and world A is as the next suite expects | dependent | The last step: it hands world A on. |

## root-metrics-live (tests/root-metrics-live.ts)
9 steps: 7 independent, 2 dependent.
| id | step | class | why |
|---|---|---|---|
| monitoring-accounts | root-telemetry.sh made Mongo's and Postgres's monitoring accounts, passwords kept in the compose env and printed nowhere | independent | Reads bootstrap's log and the compose env; changes nothing. |
| only-watch | the monitoring accounts may watch and nothing more | independent | Tries writes the accounts must be refused; a write that wrongly went through touches nothing a later step reads. |
| exporters-loopback | the exporters run from docker-compose.exporters.yml, on loopback only | independent | Reads containers and listening ports only. |
| collectors | the cluster's collector runs in root's own cluster, and root's host collector sends to it | independent | Reads the collector's service and the host collector's container only. |
| up-series | every service on root has its up series in the cluster's collector | independent | Reads series only. |
| mail-up-down | mail is up while root's mail server answers, down once it stops, and up again once it starts | dependent | It stops root's mail server; failing between stop and start leaves it stopped, and the put-back does not start it again, so world A would not hold for the next suite. |
| backup-success | backup.sh backs root up and its success arrives as koala_root_backup_last_success_seconds and stays | independent | What it writes (a restic repository, backup.json) is removed by the put-back whatever happened here. |
| mongo-down | a stopped Mongo shows as down through its exporter | independent | It stops Mongo, but the put-back that follows starts Mongo again whether or not this step passed. |
| put-back | root-metrics puts back what it changed, and world A is as the next suite expects | dependent | The last step: it hands world A on, so nothing may run once it fails. |

## instance-live (tests/instance-live.ts)
7 steps: 5 independent, 2 dependent.
| id | step | class | why |
|---|---|---|---|
| koala-on-machine | the owner's Koala, put on a machine of theirs at root, with its chart and services installed | independent | Reads My Machines at root only; world A already placed the Koala before the steps. |
| sign-in | the owner signs in at root and is handed to their instance | dependent | Every later instance request uses the session it makes. |
| sandbox-run | an agent runs code in a sandbox inside the instance's cluster | independent | A run of its own whose sandbox is released by its own procedure; nothing later reads it. |
| network-policies | only the instance's own pods reach its stores, and only its namespace reaches SearXNG and Crawl4AI | independent | Its knocker pods, if left behind by a failure, are seen by no later step. |
| temporal-tls | the instance's own pods reach its Temporal only over TLS with the instance's token | independent | A probe from the backend pod that removes its own file; changes nothing. |
| removal-at-root | deleting an account is root's: the instance removes none and points there | independent | Reads; the instance is expected to refuse the delete, and the last step works at root, not on the instance. |
| account-removed | a person removes their account at root, their Koala and machine uninstall, root removes the account last | dependent | The last step: it stops the owner's machine and removes a whole Koala. |

## hardening-live (tests/hardening-live.ts)
8 steps: 6 independent, 2 dependent.
| id | step | class | why |
|---|---|---|---|
| client-addresses | root's Caddy and an instance backend on mesh-shaped addresses: the instance sees the visitor | independent | it makes and removes its own network, Caddy and echo in its own finally; nothing later uses them |
| stack-starts | a root and an instance of their own start in production containers | dependent | every later step starts beside or calls this stack |
| temporal-plaintext-refused | production refuses to talk to Temporal in plaintext | independent | each refused container is its own, removed at the end; the stack is untouched |
| plain-http-root-refused | an instance in production refuses to sign in through root over plain http | independent | as above, on a database of its own |
| no-stub-clouds | an instance in production makes no cluster and offers no cloud | independent | reads and refused requests only |
| root-in-production | a root that is not a lab starts in production on a database of its own | dependent | the two steps after it call this root, its owner and the registered instance |
| refuses-private-addresses | root refuses an address an instance reports on this machine, a private network or the metadata service | independent | the next step sets the stored address itself |
| stored-address-never-called | an address stored before is never called | independent | the last step |

## restore-live (tests/restore-live.ts)
12 steps: 5 independent, 7 dependent. Root's mail check starts beside the node-port steps as before; what it found is now its own step, read after them.
| id | step | class | why |
|---|---|---|---|
| object-store | an S3 store on this computer stands in for the provider's object storage | dependent | the backup and restore need it |
| issuer | a stand-in OpenID issuer in a process of its own | dependent | the first root is bootstrapped with its settings |
| two-roots | two fresh roots, bootstrapped by the real bootstrap.sh in lab mode | dependent | every later step runs on them |
| sign-in-offered | the first root offers sign-in with the issuer it was given; the second offers passwords only | independent | reads and a sign-in started, never finished |
| mail-check-starts | root checks its own mail (started) | independent | it only starts mail-check.ts beside the next steps |
| node-ports-closed | root's node ports answer on loopback and mesh, and say nothing on its network address | independent | it only reads and forwards ports; once the ports are found, the next step can run even if an assertion here fails, and if they were never found the next step fails saying so |
| node-ports-reapplied | taken away, the node ports answer from outside; harden-host.sh and k3s.sh close them again | dependent | a half-done run leaves k3s without its node-port setting or restarting, which the backup and restore would carry |
| mail-check-found | what root's own mail check found | independent | it reads the finished check |
| first-root-holds | the first root holds an account, a joined machine, a mesh node and Temporal's history | dependent | the backup and the restored root are checked for exactly these |
| backs-up | the first root backs up with backup.sh | dependent | the restore needs the snapshot |
| restores | the second root restores that snapshot with restore.sh | dependent | the last step checks the restored root |
| restored-is-first | the restored root is the first one | independent | the last step |

## v1-live (tests/v1-live.ts)
15 steps: 7 independent, 8 dependent. The model server steps are registered for the first and the second model server that run on this machine's GPU vendor; when only one runs there, each second-server step says so and does nothing. "the stack is as the suite found it" stays outside the step list, after the cleanup in `finally`, and runs only when every step passed, as before.
| id | step | class | why |
|---|---|---|---|
| signs-in | the owner signs in on root's page and lands on their own Koala | dependent | every later step uses the signed-in browser |
| my-machines | My Machines shows this computer online with the GPUs it reports, as does its cluster card | dependent | it finds the GPU vendor every deploy uses |
| earlier-runs-removed | the model servers an earlier v1-live run left on this machine are destroyed and gone | dependent | an app an earlier run left holds the GPU the deploys after it need |
| no-app-holds-gpu | no app on this machine asks for its GPUs before the suite deploys | dependent | a GPU already held would starve the deploys after it; it also picks the model servers and the GPU resource |
| first-server-deploys | Deploy an app: the first model server on one GPU, through the wizard | dependent | the default, chat and destroy steps act on the app it makes |
| first-server-default | Studio → Models offers the first server's model, and the owner makes it the default | dependent | half done, the chat would run on another model |
| first-server-chat | a Koala chat answers from the first server's model, on this machine's GPU | independent | its turn has ended by the time it asserts; the app stays for the destroy step |
| first-server-destroyed | Infrastructure: the owner destroys the first server's app, and it is gone | dependent | an app left holding the GPU would starve the second deploy |
| node-advertises-gpus | the machine's node advertises the GPUs it reports to the scheduler | independent | a read of the node; changes nothing |
| second-server-deploys | Deploy an app: the second model server on one GPU, through the wizard | dependent | as for the first |
| second-server-default | Studio → Models offers the second server's model, and the owner makes it the default | dependent | as for the first |
| second-server-chat | a Koala chat answers from the second server's model | independent | as for the first |
| second-server-destroyed | Infrastructure: the owner destroys the second server's app | dependent | as for the first |
| infrastructure | Infrastructure shows every section and what needs attention | independent | it only reads the page |
| settings | Settings shows the account and the instance's own settings | independent | it only reads the page |
| logs-out | logging out ends the session | independent | the last step |

## browser-live (tests/browser-live.ts)
5 steps: 2 independent, 3 dependent.
| id | step | class | why |
|---|---|---|---|
| stack-starts | a root and an instance with its engine worker start in containers from this commit's image | dependent | every later step runs against this stack, model stand-in and browser |
| signs-in | the owner signs in on root's page and lands on their instance | dependent | every later step uses the signed-in browser session |
| chats | the owner gives Koala a model through Studio → Models, makes it the default, and Koala answers | dependent | half done, the instance can still stand on its first-model page, which the later pages would see in place of the sidebar |
| infrastructure | Infrastructure shows every section and what needs attention | independent | it only reads pages; the next step navigates by the sidebar wherever this one left off |
| settings-signs-out | Settings shows the account and the instance's settings, and logging out ends the session | independent | the last step; nothing comes after it |

## checks-live (tests/checks-live.ts)
3 steps: 2 independent, 1 dependent. Its scenarios already run to the end in one run and their checks are gathered across scenarios before anything is asserted, so it stays three steps.
| id | step | class | why |
|---|---|---|---|
| scenarios-run | [1] the scenarios run on the check runner, each a run of its own, to the end | dependent | the later steps read the results it gathers |
| every-check-passes | every scenario has a real run, and every check passes | independent | it asserts on results already gathered and changes nothing |
| runs-open-no-space-left | [3] the person can still open every run, and no space is left behind | independent | it reads runs, spaces and the owner's records; the last step |

## odoo-release-live (tests/odoo-release-live.ts)
16 steps: 7 independent, 9 dependent. Each "[n]" heading is a step. The "[6]" removal of what a stopped run made stays in `finally`, outside the list, as before.
| id | step | class | why |
|---|---|---|---|
| project-made | [1] a project with no cluster picked, so on Koala's own cluster | dependent | everything after works in this project |
| first-release | [2] the Odoo starter and a module land on main in one commit and release into slot a | dependent | the live app every later step uses |
| app-edited | [2a] someone works in the live app: a field, an edited form, probes with notes | dependent | the preview's comparison, the cut-over and the adoption check exactly what it made |
| vault-wiped | [2b] the vault loses the project's workspace and reader; the app keeps what it was given | dependent | half done, the vault is in a state the next release's vault checks would see; it also records what the app was given |
| preview | [3] a new module adds a field and the probe loses its note: slot b waits in preview | dependent | every later step works on this preview |
| preview-says-loss | [3e] the preview says what cutting over would lose, and keeps what was made in the app | independent | reads only |
| preview-tests-pass | [3a] the preview is quiet and passes the project's browser tests | independent | waits until the tests have ended, then reads |
| preview-lists-files | [3g] the preview lists the files it changes since what is live | independent | reads only; it keeps the list before asserting, for [3f] to compare with |
| failing-spec | [3c] a spec that cannot pass, pushed alone: the waiting preview runs it | dependent | it pushes a commit, and [3d], [3f] and [4] act on the run it makes |
| tests-run-again | [3d] running the tests again from the card | independent | it waits for the rerun to end before asserting, so nothing it started is still running |
| released-again | [3f] the first preview's build released again: prepared afresh and tested | dependent | the cut-over takes its release |
| through-traefik | [3b] the live app and its preview each answer on their own host through Traefik | independent | reads only |
| cut-over | [4] cutting over waits for the loss to be confirmed, then moves to slot b | dependent | the rollback and the adoption start from it |
| roll-back | [4a] rolling back returns the app to slot a exactly as it was | dependent | half done, the app is split across slots, which [4b]'s release would see |
| adopted-into-git | [4b] what was made in the live app is brought into git by a scripted story and kept by the next release | independent | its own finally puts the default model back and removes the scripted one; deleting the project after it works from any state |
| project-deleted | [5] deleting the project while its app is live takes the app with it | dependent | the last step; it is also what clears the project for `finally` |


# Carried from the first computer, 2026-12-31

Not code. Delete this branch once unpacked.

- `koala-git-records.tar.zst.part00`, `.part01`: the kept proofs (`koala-coupling`) and the recorded test times and ship records (`koala-gates`) from the checkout's `.git`.
- `claude-plans-and-memory.tar.zst`: audit reports, plan drafts and Claude's memory notes for this project.

Unpack, from a checkout of the code on the other computer:

    git fetch origin carry/2026-12-31
    git archive FETCH_HEAD | tar -x -C /tmp/koala-carry      # after: mkdir -p /tmp/koala-carry
    cat /tmp/koala-carry/koala-git-records.tar.zst.part* | tar --zstd -x -C .git
    tar --zstd -x -C ~/.claude -f /tmp/koala-carry/claude-plans-and-memory.tar.zst

The memory notes unpack to `~/.claude/projects/-home-luno-Code-provisioning/memory`; move them if the checkout sits at another path.

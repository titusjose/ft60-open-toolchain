# Prompt, and ENV so that busybox ash reads the kw layer's shrc in
# interactive non-login shells (as unkernel's Alpine image does).
PS1='\[\033[36m\]\w \[\033[35m\]$\[\033[0m\] '
export PS1 ENV=/usr/lib/kw/shrc

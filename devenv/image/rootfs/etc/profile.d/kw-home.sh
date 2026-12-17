# A shell started with HOME=/ gets its account's home (from unkernel's Alpine image).
if [ "$HOME" = / ]; then
	_kw_home=$(awk -F: -v id="$(id -u)" '$3 == id { print $6; exit }' /etc/passwd)
	if [ -n "$_kw_home" ] && [ -d "$_kw_home" ]; then
		export HOME=$_kw_home
		[ "$PWD" = / ] && cd "$HOME"
	fi
	unset _kw_home
fi

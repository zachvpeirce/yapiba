/** Where sign-in goes on to. Only the connector approval page may be asked for; anything else is `/`. */
export function nextAfterSignIn(value: string | null | undefined): string {
	if (!value || !value.startsWith('/authorize?') || value.length > 4000) return '/';
	return /^\/authorize\?[\x21-\x7e]*$/.test(value) ? value : '/';
}

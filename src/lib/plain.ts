/**
 * Some messages arrive as HTML. This turns them into the plain text they stand for, when they
 * are shown; what is stored is left as it came. The result is only ever shown as text. Tags
 * not listed here are left alone, as someone may simply have typed them.
 */
const BLOCK = 'p|ul|ol|li|blockquote|pre|div|h[1-6]';
const INLINE = 'a|b|i|u|s|em|strong|code|span|del|strike|sup|sub|font';

const LOOKS_LIKE_HTML = new RegExp(`<br\\s*/?>|</(${BLOCK}|${INLINE})>`, 'i');
/** The line breaks written between blocks say nothing: the tags do. */
const AROUND_BLOCKS = new RegExp(`\\n*(</?(?:${BLOCK})(?:\\s[^<>]*)?>)\\n*`, 'gi');
const LEFT_OVER = new RegExp(`</?(?:${BLOCK}|${INLINE})(?:\\s[^<>]*)?/?>`, 'gi');

const open = (tag: string) => new RegExp(`<${tag}(?:\\s[^<>]*)?>`, 'gi');

/** A link's words, followed by its address when the words do not already give it. */
function link(_: string, href: string, words: string) {
	const said = words.replace(LEFT_OVER, '');
	// A mention of someone is just their name.
	if (!/^(https?:|mailto:)/i.test(href) || href.startsWith('https://matrix.to/')) return said;
	const bare = (s: string) => s.replace(/^(https?:\/\/|mailto:)(www\.)?|\/$/gi, '');
	if (bare(said) === bare(href)) return said;
	// Long addresses are often shortened in the words: show the whole one instead.
	const short = bare(said).replace(/(…|\.\.\.)$/, '');
	return short !== bare(said) && bare(href).startsWith(short) ? href : `${said} (${href})`;
}

const numbered = (_: string, items: string) => {
	let n = 0;
	return `${items.replace(open('li'), () => `${++n}. `)}\n`;
};

const quoted = (_: string, inner: string) =>
	`${inner
		.replace(/<br\s*\/?>/gi, '\n')
		.replace(/<\/p>/gi, '\n')
		.replace(LEFT_OVER, '')
		.trim()
		.replace(/^/gm, '> ')}\n`;

export function plainText(text: string): string {
	if (!LOOKS_LIKE_HTML.test(text)) return text;
	return text
		.replace(AROUND_BLOCKS, '$1')
		.replace(/<br\s*\/?>\n?/gi, '\n')
		.replace(/<a\s[^<>]*?href="([^"]*)"[^<>]*>([\s\S]*?)<\/a>/gi, link)
		.replace(/<blockquote(?:\s[^<>]*)?>([\s\S]*?)<\/blockquote>/gi, quoted)
		.replace(/<ol(?:\s[^<>]*)?>([\s\S]*?)<\/ol>/gi, numbered)
		.replace(open('li'), '• ')
		.replace(/<\/li>/gi, '\n')
		.replace(/<\/(ul|ol)>/gi, '\n')
		.replace(/<(ul|ol)(\s[^<>]*)?>/gi, '')
		.replace(/<\/(p|h[1-6]|pre)>/gi, '\n\n')
		.replace(/<\/div>/gi, '\n')
		.replace(LEFT_OVER, '')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

/** The list keeps only the start of a message, which may end part way through a tag. */
export const previewText = (start: string) => plainText(start).replace(/<\/?[a-z][^<>]*$/i, '');

/**
 * Just enough XML to read what a CardDAV server answers: elements by namespace and name, and
 * their text. Nothing is fetched or expanded, so a document cannot make this do anything else.
 */
export type Element = { ns: string; name: string; children: Element[]; text: string };

const NAMED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

const unescape = (text: string) =>
	text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, code: string) => {
		if (code[0] !== '#') return NAMED[code] ?? whole;
		const point = code[1] === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
		return point <= 0x10ffff ? String.fromCodePoint(point) : whole;
	});

const TOKEN =
	/<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[!?][^>]*>|<(\/?)([^\s/>]+)((?:"[^"]*"|'[^']*'|[^'">])*?)(\/?)>|([^<]+)/g;

export function parseXml(source: string): Element {
	const root: Element = { ns: '', name: '', children: [], text: '' };
	const open = [{ element: root, spaces: {} as Record<string, string> }];
	for (const [, cdata, closing, tag, attributes, empty, text] of source.matchAll(TOKEN)) {
		const top = open[open.length - 1];
		if (cdata !== undefined) top.element.text += cdata;
		else if (text !== undefined) top.element.text += unescape(text);
		else if (closing) {
			if (open.length > 1) open.pop();
		} else if (tag) {
			const spaces = { ...top.spaces };
			for (const [, prefix, double, single] of attributes.matchAll(
				/\sxmlns(?::([\w.-]+))?\s*=\s*(?:"([^"]*)"|'([^']*)')/g
			)) {
				spaces[prefix ?? ''] = double ?? single;
			}
			const colon = tag.indexOf(':');
			const element: Element = {
				ns: spaces[colon < 0 ? '' : tag.slice(0, colon)] ?? '',
				name: tag.slice(colon + 1),
				children: [],
				text: ''
			};
			top.element.children.push(element);
			if (!empty) open.push({ element, spaces });
		}
	}
	return root;
}

/** Every element of this name, however deep. */
export function findAll(element: Element, ns: string, name: string): Element[] {
	return element.children.flatMap((child) => [
		...(child.ns === ns && child.name === name ? [child] : []),
		...findAll(child, ns, name)
	]);
}

export const find = (element: Element, ns: string, name: string): Element | undefined =>
	findAll(element, ns, name)[0];

export const escapeXml = (text: string) =>
	text.replace(/[<>&"]/g, (c) => `&${{ '<': 'lt', '>': 'gt', '&': 'amp', '"': 'quot' }[c]};`);

/**
 * Swiping a row with a finger: right for one thing, left for another. Give the element
 * `touch-pan-y`, so the page still scrolls and the sideways movement comes here.
 */
import type { Attachment } from 'svelte/attachments';

const FAR = 80;

export function swipe(right?: () => void, left?: () => void): Attachment<HTMLElement> {
	return (node) => {
		let start: { x: number; y: number } | undefined;
		let moved = 0;
		let swallow = false;

		const reset = () => {
			start = undefined;
			moved = 0;
			node.style.transform = '';
			delete node.dataset.swipe;
		};
		const down = (e: PointerEvent) => {
			swallow = false;
			if (e.pointerType === 'touch') start = { x: e.clientX, y: e.clientY };
		};
		const move = (e: PointerEvent) => {
			if (!start) return;
			const x = e.clientX - start.x;
			// Mostly up or down is scrolling.
			if (!moved && Math.abs(e.clientY - start.y) > Math.abs(x)) return reset();
			if (Math.abs(x) < 10) return;
			moved = (x > 0 ? right : left) ? x : 0;
			node.style.transform = `translateX(${moved}px)`;
			if (Math.abs(moved) >= FAR) node.dataset.swipe = moved > 0 ? 'right' : 'left';
			else delete node.dataset.swipe;
		};
		const up = () => {
			const x = moved;
			swallow = Math.abs(x) > 10;
			reset();
			if (x >= FAR) right?.();
			else if (x <= -FAR) left?.();
		};
		// The tap that ends a swipe must not also open the task.
		const click = (e: Event) => {
			if (!swallow) return;
			swallow = false;
			e.stopPropagation();
			e.preventDefault();
		};

		node.addEventListener('pointerdown', down);
		node.addEventListener('pointermove', move);
		node.addEventListener('pointerup', up);
		node.addEventListener('pointercancel', reset);
		node.addEventListener('click', click, true);
		return () => {
			node.removeEventListener('pointerdown', down);
			node.removeEventListener('pointermove', move);
			node.removeEventListener('pointerup', up);
			node.removeEventListener('pointercancel', reset);
			node.removeEventListener('click', click, true);
		};
	};
}

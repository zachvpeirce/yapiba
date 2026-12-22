<script lang="ts">
	import Wizard from './Wizard.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<main class="flex h-dvh justify-center overflow-y-auto p-4 lg:p-8">
	<Wizard steps={data.steps} practice={data.practice} />
</main>

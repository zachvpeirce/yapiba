<script lang="ts">
	import Wizard from '../../setup/Wizard.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<Wizard steps={data.steps} practice={data.practice} here />

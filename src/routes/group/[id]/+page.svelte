<script lang="ts">
	import { page } from '$app/state';
	import Messages from '#lib/Messages.svelte';
</script>

<Messages groupId={page.params.id!} />

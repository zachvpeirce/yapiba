<script lang="ts">
	import { page } from '$app/state';
	import Profile from '#lib/Profile.svelte';
</script>

<Profile id={page.params.id!} />

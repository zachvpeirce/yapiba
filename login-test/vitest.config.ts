import { defineConfig } from 'vitest/config';

// The real sign-in, against `node build` and a pretend provider. Run with `npm run test:login`.
export default defineConfig({
	test: {
		include: ['login-test/**/*.test.ts'],
		environment: 'node',
		testTimeout: 30_000,
		hookTimeout: 60_000,
		expect: { requireAssertions: true }
	}
});

import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "realty-deal-inbox",
		compatibilityDate: "2025-03-01",
		entrypoint: "worker.js",
		workersDev: true,
		env: {
			INBOX_DOMAIN: bindings.text("peycheff.com"),
			LEGACY_INBOX_DOMAIN: bindings.text("realty.peycheff.com"),
			INBOX_PREFIX: bindings.text("brief-"),
			R2_ARCHIVE_PREFIX: bindings.text("deal-inbox"),
			OUTBOUND_ENABLED: bindings.text("false"),
			DEAL_ARCHIVE_R2: bindings.r2({
				name: "peycheff-personal-artifacts",
			}),
		},
	},
});

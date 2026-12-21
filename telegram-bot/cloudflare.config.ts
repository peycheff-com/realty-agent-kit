import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "realty-telegram-bot",
		compatibilityDate: "2025-03-01",
		compatibilityFlags: ["fetch_redirect_error"],
		entrypoint: "src/worker.js",
		workersDev: true,
		env: {
			AI_AUDITOR: bindings.worker({ worker: "realty-ai-auditor" }),
			REALTY_API_BASE: bindings.text("https://realty.peycheff.com"),
			REALTY_AI_AUDITOR_URL: bindings.text("https://realty-ai-auditor.peycheff-com.workers.dev/audit"),
			OUTBOUND_MODE: bindings.text("live"),
		},
	},
});

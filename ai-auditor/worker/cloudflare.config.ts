import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "realty-ai-auditor",
		compatibilityDate: "2025-03-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "worker.js",
		workersDev: true,
		env: {
			AI: bindings.ai(),
			TEXT_MODEL: bindings.text("@cf/meta/llama-3.3-70b-instruct-fp8-fast"),
			TEXT_FALLBACK_MODEL: bindings.text("@cf/meta/llama-3.1-8b-instruct-fast"),
			VISION_MODEL: bindings.text("@cf/meta/llama-4-scout-17b-16e-instruct"),
			VISION_FALLBACK_MODEL: bindings.text("@cf/google/gemma-3-12b-it"),
		},
	},
});

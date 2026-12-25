import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "realty-ai-auditor",
		compatibilityDate: "2025-03-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "worker.js",
		workersDev: true,
		observability: {
			enabled: true,
			headSamplingRate: 1,
			traces: {
				enabled: true,
			},
		},
		env: {
			AI: bindings.ai(),
			TEXT_MODEL: bindings.text("@cf/qwen/qwen3.8-27b"),
			TEXT_FALLBACK_MODEL: bindings.text("@cf/google/gemma-4-26b-a4b-it"),
			VISION_MODEL: bindings.text("@cf/meta/llama-4-scout-17b-16e-instruct"),
			VISION_FALLBACK_MODEL: bindings.text("@cf/google/gemma-3-12b-it"),
		},
	},
});

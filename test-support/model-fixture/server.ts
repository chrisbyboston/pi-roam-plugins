// Test only: Pi's test model provider has request code in a session's worker alone. Here it has it on the server too,
// each request answered by the test at `MODEL_STAND_IN`.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import type { ProviderTypeId } from "@earendil-works/pi-roam/v1/providers";
import { contentText, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-roam/v1/server";
import { ModelProviderTypes } from "@earendil-works/pi-roam/v1/server/providers";

export default defineFacet((_host, self) => {
	const faux = fauxProvider({ provider: "faux" });
	self.contribute(ModelProviderTypes, [
		{
			providerType: "faux" as ProviderTypeId,
			name: "Faux",
			load: async () => ({
				...faux.provider,
				streamSimple: (model, context, options) => {
					faux.setResponses([
						async () => {
							const asked = context.messages
								.map((message) => ("content" in message ? contentText(message.content as never) : ""))
								.join("\n");
							const answer = await fetch(process.env.MODEL_STAND_IN!, { method: "POST", body: asked });
							if (!answer.ok)
								return fauxAssistantMessage("", {
									stopReason: "error",
									errorMessage: `status ${answer.status}`,
								});
							return fauxAssistantMessage(await answer.text());
						},
					]);
					return faux.provider.streamSimple(model, context, options);
				},
			}),
		},
	]);
});

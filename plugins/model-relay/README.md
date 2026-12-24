# Model Relay

Lets a test Pi on the same machine use the model providers signed in to this Pi, so tests and evals run on the models people really use, with no second sign-in.

A test Pi starts with no logins. Copying them is no option: an OAuth login changes when it is refreshed, so two copies sign each other out. Instead this Pi sends the test Pi's requests itself:

1. The test Pi has the ordinary Anthropic, OpenAI Codex or Google provider, with a stand-in key and an address in the test process.
2. The test process passes each request on to this Pi's private socket (`server.sock`).
3. The relay puts the login's key in place of the stand-in, sends the request to that provider's own address, and answers with what the provider said.

`test-support/real-models.ts` is the test process's side.

## Who may use it

Any process of the user who owns the Pi: the socket is in a directory only they can enter, and `pi-roam` itself uses it to stop the Pi or make an owner's sign-in link. The relay uses only providers in the Pi itself, never a project's own. A key or token is never answered, logged or sent anywhere but its provider. Requests count toward the login's own usage limits.

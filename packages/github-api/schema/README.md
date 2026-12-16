## Files Within

This holds default schemas loaded into the simulator. There is intent that folks could bring their own or otherwise specify other versions to download on the fly.

### REST

The REST API is generated through an OpenAPI spec published and updated at [github/rest-api-description](https://github.com/github/rest-api-description/tree/main/descriptions/api.github.com).

The sync adds a `text/html` 404 response for the built-in organization and repository installation handlers. If you provide a custom schema that uses an explicit 404, a `4XX` range, or a `default` response for these handlers, include that media type to match their response.

### GraphQL

We hold two versions: the github.com version and the enterprise version.

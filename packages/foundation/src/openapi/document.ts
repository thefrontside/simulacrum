import type { OpenAPIV3, OpenAPIV3_1 as V31 } from "openapi-types";

// openapi-types stops at 3.1. Extend the objects whose shape changes for 3.2.
type Reference = V31.ReferenceObject;
type Schema = boolean | Record<string, unknown>;
type Example = V31.ExampleObject & { dataValue?: unknown; serializedValue?: string };
type Examples = Record<string, Example | Reference>;
type MediaType = Omit<V31.MediaTypeObject, "schema" | "examples"> & {
  schema?: Schema;
  itemSchema?: Schema;
  examples?: Examples;
  itemEncoding?: V31.EncodingObject;
  prefixEncoding?: readonly V31.EncodingObject[];
};
type Content = Record<string, MediaType | Reference>;
type Parameter = Omit<V31.ParameterObject, "content" | "schema" | "examples"> & {
  content?: Content;
  schema?: Schema;
  examples?: Examples;
};
type Body = Omit<V31.RequestBodyObject, "content"> & { content: Content };
type Response = Omit<V31.ResponseObject, "content" | "description"> & {
  content?: Content;
  description?: string;
  summary?: string;
};
type Server = V31.ServerObject & { name?: string };
type Operation = Omit<
  V31.OperationObject,
  "parameters" | "requestBody" | "responses" | "tags" | "servers"
> & {
  parameters?: readonly (Reference | Parameter)[];
  requestBody?: Reference | Body;
  responses?: Record<string, Response | Reference>;
  tags?: readonly string[];
  servers?: readonly Server[];
};
type PathItem = Partial<Record<V31.HttpMethods | "query", Operation>> & {
  $ref?: string;
  summary?: string;
  description?: string;
  servers?: readonly Server[];
  parameters?: readonly (Reference | Parameter)[];
  additionalOperations?: Record<string, Operation>;
};
type Components = Omit<
  V31.ComponentsObject,
  "parameters" | "responses" | "requestBodies" | "examples" | "pathItems" | "schemas"
> & {
  parameters?: Record<string, Reference | Parameter>;
  responses?: Record<string, Reference | Response>;
  requestBodies?: Record<string, Reference | Body>;
  examples?: Examples;
  pathItems?: Record<string, Reference | PathItem>;
  schemas?: Record<string, Schema>;
  mediaTypes?: Content;
};

export type OpenApi32Document = Omit<
  V31.Document,
  "openapi" | "paths" | "components" | "tags" | "servers" | "webhooks"
> & {
  openapi: `3.2.${number}`;
  $self?: string;
  paths?: Record<string, PathItem>;
  webhooks?: Record<string, Reference | PathItem>;
  components?: Components;
  tags?: readonly (V31.TagObject & { summary?: string; parent?: string; kind?: string })[];
  servers?: readonly Server[];
};

export type OpenApiDocument = OpenAPIV3.Document | V31.Document | OpenApi32Document;
export type OpenApiVersion = "3.0" | "3.1" | "3.2";

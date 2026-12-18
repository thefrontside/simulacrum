/**
 * Type-level helpers for OpenAPI documents represented as `as const` values.
 * These types deliberately cover the useful simulator subset without trying
 * to validate the OpenAPI document or reproduce every JSON Schema semantic.
 */

type AnyRecord = object;

export type OpenApiSchemaType<Schema, Document = Schema> = Schema extends AnyRecord
  ? Schema extends { $ref: infer Ref extends string }
    ? OpenApiSchemaType<ResolveJsonPointer<Document, Ref>, Document>
    : Schema extends { nullable: true; type: string }
      ?
          | OpenApiSchemaTypeWithoutNullable<Schema, Document>
          | (Document extends { openapi: `3.${1 | 2}.${string}` }
              ? never
              : Schema extends { const: unknown } | { enum: readonly unknown[] }
                ? never
                : null)
      : OpenApiSchemaTypeWithoutNullable<Schema, Document>
  : unknown;

type OpenApiSchemaTypeWithoutNullable<Schema, Document> = Schema extends AnyRecord
  ? Schema extends { const: infer Value }
    ? Value
    : Schema extends { enum: readonly (infer Value)[] }
      ? Value
      : Schema extends { oneOf: readonly (infer Variant)[] }
        ? OpenApiSchemaType<Variant, Document>
        : Schema extends { anyOf: readonly (infer Variant)[] }
          ? OpenApiSchemaType<Variant, Document>
          : Schema extends { allOf: readonly (infer Variant)[] }
            ? UnionToIntersection<OpenApiSchemaType<Variant, Document>>
            : Schema extends { type: readonly (infer Type)[] }
              ? SchemaTypeUnion<Type, Schema, Document>
              : Schema extends { type: infer Type }
                ? SchemaType<Type, Schema, Document>
                : Schema extends { properties: AnyRecord }
                  ? OpenApiObjectType<Schema, Document>
                  : unknown
  : unknown;

type SchemaType<Type, Schema, Document> = Type extends "null"
  ? null
  : Type extends "string"
    ? string
    : Type extends "number" | "integer"
      ? number
      : Type extends "boolean"
        ? boolean
        : Type extends "array"
          ? OpenApiArrayType<Schema, Document>
          : Type extends "object"
            ? OpenApiObjectType<Schema, Document>
            : unknown;

type SchemaTypeUnion<Type, Schema, Document> = Type extends unknown
  ? Type extends "null"
    ? null
    : SchemaType<Type, Schema, Document>
  : never;

type OpenApiTuple<
  Prefix extends readonly unknown[],
  Rest,
  Document,
  Schema,
  Items extends unknown[] = [],
  RestItems extends unknown[] = [],
> = Schema extends { minItems: Items["length"] }
  ? OpenApiTuple<Prefix, Rest, Document, Omit<Schema, "minItems">, Items, RestItems>
  : Schema extends { maxItems: Items["length"] }
    ? AllowedTupleLength<Schema, Items>
    : Prefix extends readonly [infer Head, ...infer Tail]
      ?
          | AllowedTupleLength<Schema, Items>
          | OpenApiTuple<
              Tail,
              Rest,
              Document,
              Schema,
              [...Items, OpenApiSchemaType<Head, Document>]
            >
      : Rest extends false
        ? AllowedTupleLength<Schema, Items>
        : Schema extends { minItems: number } | { maxItems: number }
          ? RestItems["length"] extends 32
            ? // Keep inference usable for schemas declaring very large arrays.
              [...Items, ...OpenApiSchemaType<Rest, Document>[]]
            :
                | AllowedTupleLength<Schema, Items>
                | OpenApiTuple<
                    [],
                    Rest,
                    Document,
                    Schema,
                    [...Items, OpenApiSchemaType<Rest, Document>],
                    [...RestItems, unknown]
                  >
          : [...Items, ...OpenApiSchemaType<Rest, Document>[]];

type AllowedTupleLength<Schema, Items extends unknown[]> = Schema extends {
  minItems: infer Min extends number;
}
  ? number extends Min
    ? Items
    : never
  : Items;

type OpenApiArrayType<Schema, Document> = Schema extends {
  prefixItems: infer Prefix extends readonly unknown[];
}
  ? OpenApiTuple<Prefix, Schema extends { items: infer Rest } ? Rest : true, Document, Schema>
  : Schema extends { items: infer Prefix extends readonly unknown[] }
    ? OpenApiTuple<
        Prefix,
        Schema extends { additionalItems: infer Rest } ? Rest : true,
        Document,
        Schema
      >
    : Schema extends { items: infer Item }
      ? OpenApiSchemaType<Item, Document>[]
      : unknown[];

type OpenApiObjectType<Schema, Document> = Schema extends {
  properties: infer Properties extends AnyRecord;
}
  ? Simplify<
      RequiredProperties<Properties, RequiredPropertyNames<Schema>, Document> &
        OptionalProperties<Properties, RequiredPropertyNames<Schema>, Document> &
        AdditionalProperties<
          Schema,
          Document,
          OpenApiSchemaType<Properties[keyof Properties], Document>
        >
    >
  : AdditionalProperties<Schema, Document>;

type RequiredPropertyNames<Schema> = Schema extends {
  required: readonly (infer Name)[];
}
  ? Extract<Name, PropertyKey>
  : never;

type RequiredProperties<Properties extends AnyRecord, RequiredNames, Document> = {
  [Name in keyof Properties as Name extends RequiredNames ? Name : never]-?: OpenApiSchemaType<
    Properties[Name],
    Document
  >;
};

type OptionalProperties<Properties extends AnyRecord, RequiredNames, Document> = {
  [Name in keyof Properties as Name extends RequiredNames ? never : Name]?: OpenApiSchemaType<
    Properties[Name],
    Document
  >;
};

type AdditionalProperties<Schema, Document, Declared = never> = Schema extends {
  additionalProperties: infer Additional;
}
  ? Additional extends false
    ? unknown
    : Additional extends true
      ? Record<string, unknown>
      : Record<string, OpenApiSchemaType<Additional, Document> | Declared>
  : unknown;

export type ResolveJsonPointer<Root, Ref extends string> = Ref extends `#/${infer Path}`
  ? ResolvePointerPath<Root, Path>
  : Root extends { $self: infer Self extends string }
    ? Ref extends `${Self}#/${infer Path}`
      ? ResolvePointerPath<Root, Path>
      : unknown
    : unknown;

type ResolvePointerPath<Value, Path extends string> = Path extends `${infer Head}/${infer Tail}`
  ? ResolvePointerPart<Value, Head> extends infer Next
    ? ResolvePointerPath<Next, Tail>
    : never
  : ResolvePointerPart<Value, Path>;

type ResolvePointerPart<Value, Part extends string> = Value extends AnyRecord
  ? DecodePointerPart<Part> extends infer Key extends PropertyKey
    ? Key extends keyof Value
      ? Value[Key]
      : unknown
    : unknown
  : unknown;

type DecodePointerPart<
  Part extends string,
  Decoded extends string = "",
> = Part extends `~1${infer Suffix}`
  ? DecodePointerPart<Suffix, `${Decoded}/`>
  : Part extends `~0${infer Suffix}`
    ? DecodePointerPart<Suffix, `${Decoded}~`>
    : Part extends `${infer Head}${infer Tail}`
      ? DecodePointerPart<Tail, `${Decoded}${Head}`>
      : `${Decoded}${Part}`;

type PathsOf<Document> = Document extends { paths: infer Paths extends AnyRecord } ? Paths : {};

type ResolvedPathItem<Item, Document, Seen extends string = never> = Item extends {
  $ref: infer Ref extends string;
}
  ? Ref extends Seen
    ? Omit<Item, "$ref">
    : Omit<ResolvedPathItem<ResolveJsonPointer<Document, Ref>, Document, Seen | Ref>, keyof Item> &
        Omit<Item, "$ref">
  : Item;

type PathItemAt<Document, Path extends keyof PathsOf<Document>> = ResolvedPathItem<
  PathsOf<Document>[Path],
  Document
>;

type PathOperations<Item> = Item extends { additionalOperations: infer Additional }
  ? Omit<Item, "additionalOperations"> & Additional
  : Item;

type OperationFromPathItem<PathItem, OperationId extends PropertyKey> = PathItem extends AnyRecord
  ? {
      [Key in keyof PathItem]: PathItem[Key] extends { operationId: OperationId }
        ? PathItem[Key]
        : never;
    }[keyof PathItem]
  : never;

type OperationIdsFromPathItem<PathItem> = PathItem extends AnyRecord
  ? {
      [Key in keyof PathItem]: PathItem[Key] extends {
        operationId: infer OperationId extends PropertyKey;
      }
        ? OperationId
        : never;
    }[keyof PathItem]
  : never;

export type OpenApiOperationId<Document> = {
  [Path in keyof PathsOf<Document>]: OperationIdsFromPathItem<
    PathOperations<PathItemAt<Document, Path>>
  >;
}[keyof PathsOf<Document>];

export type OpenApiOperationFor<Document, OperationId extends PropertyKey> = {
  [Path in keyof PathsOf<Document>]: OperationFromPathItem<
    PathOperations<PathItemAt<Document, Path>>,
    OperationId
  >;
}[keyof PathsOf<Document>];

export type OpenApiOperationForPath<
  Document,
  Path extends keyof PathsOf<Document>,
  Method extends PropertyKey,
> =
  PathItemAt<Document, Path> extends AnyRecord
    ? Method extends keyof PathOperations<PathItemAt<Document, Path>>
      ? PathOperations<PathItemAt<Document, Path>>[Method]
      : never
    : never;

type ResponsesOf<Operation> = Operation extends {
  responses: infer Responses extends AnyRecord;
}
  ? Responses
  : {};

type ResponseEntry<Responses, Status extends PropertyKey> = Status extends keyof Responses
  ? Responses[Status]
  : `${Status & (string | number)}` extends keyof Responses
    ? Responses[`${Status & (string | number)}`]
    : NumericString<Status> extends infer Code
      ? Code extends keyof Responses
        ? Responses[Code]
        : never
      : never;

type ResponseForStatus<Responses, Status extends PropertyKey> = [
  ResponseEntry<Responses, Status>,
] extends [never]
  ? `${Status & (string | number)}` extends `${infer Class extends 1 | 2 | 3 | 4 | 5}${Digit}${Digit}`
    ? `${Class}XX` extends keyof Responses
      ? Responses[`${Class}XX`]
      : ResponseEntry<Responses, "default">
    : ResponseEntry<Responses, "default">
  : ResponseEntry<Responses, Status>;

type ContentBody<Content, Document> = Content extends AnyRecord
  ? "application/json" extends keyof Content
    ? MediaTypeBody<Content["application/json"], Document>
    : {
          [MediaType in keyof Content]: MediaType extends `application/${string}+json`
            ? MediaTypeBody<Content[MediaType], Document>
            : never;
        }[keyof Content] extends infer JsonBody
      ? [JsonBody] extends [never]
        ? Content[keyof Content] extends infer Entry
          ? MediaTypeBody<Entry, Document>
          : undefined
        : JsonBody
      : undefined
  : undefined;

type MediaTypeBody<Entry, Document> = Entry extends { $ref: infer Ref extends string }
  ? MediaTypeBody<ResolveJsonPointer<Document, Ref>, Document>
  : Entry extends { schema: infer Schema }
    ? OpenApiSchemaType<Schema, Document>
    : Entry extends { example: infer Example }
      ? Example
      : undefined;

type Digit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
type NumericString<Value> = Value extends `${infer Status extends number}` ? Status : never;
type StatusNumber<Status extends PropertyKey> = Status extends number
  ? Status
  : Status extends `${infer Number extends number}`
    ? Number
    : Status extends `${infer Category extends 1 | 2 | 3 | 4 | 5}XX`
      ? NumericString<`${Category}${Digit}${Digit}`>
      : string extends Status
        ? number
        : never;

type StatusForEntry<Status extends PropertyKey, Responses> = Status extends `${1 | 2 | 3 | 4 | 5}XX`
  ? Exclude<StatusNumber<Status>, StatusNumber<Exclude<keyof Responses, `${string}XX` | "default">>>
  : Status extends "default"
    ? Exclude<
        StatusNumber<"1XX" | "2XX" | "3XX" | "4XX" | "5XX">,
        StatusNumber<Exclude<keyof Responses, "default">>
      >
    : StatusNumber<Status>;

type OpenApiResponseForOperation<Operation, Document> = Operation extends infer CurrentOperation
  ? {
      [Status in keyof ResponsesOf<CurrentOperation> & PropertyKey]: {
        status: StatusForEntry<Status, ResponsesOf<CurrentOperation>>;
        json: ResponseBodyForEntry<ResponseEntry<ResponsesOf<CurrentOperation>, Status>, Document>;
      };
    }[keyof ResponsesOf<CurrentOperation> & PropertyKey]
  : never;

export type OpenApiResponseFor<
  Document,
  OperationId extends PropertyKey,
> = OpenApiResponseForOperation<OpenApiOperationFor<Document, OperationId>, Document>;

export type OpenApiResponseForPath<
  Document,
  Path extends keyof PathsOf<Document>,
  Method extends PropertyKey,
> = OpenApiResponseForOperation<OpenApiOperationForPath<Document, Path, Method>, Document>;

export type OpenApiResponseBodyFor<
  Document,
  OperationId extends PropertyKey,
  Status extends PropertyKey,
> = ResponseBodyForEntry<
  ResponseForStatus<ResponsesOf<OpenApiOperationFor<Document, OperationId>>, Status>,
  Document
>;

type ResponseBodyForEntry<Entry, Document> = Entry extends {
  $ref: infer Ref extends string;
}
  ? ResponseBodyForEntry<ResolveJsonPointer<Document, Ref>, Document>
  : Entry extends { content: infer Content }
    ? ContentBody<Content, Document>
    : undefined;

type ParametersOf<Operation> = Operation extends {
  parameters: readonly (infer Parameter)[];
}
  ? Parameter
  : never;

type PathParametersNotOverridden<PathParameters, OperationParameters, Document> =
  PathParameters extends unknown
    ? ParameterIdentity<ResolvedParameter<PathParameters, Document>> extends ParameterIdentity<
        ResolvedParameter<OperationParameters, Document>
      >
      ? never
      : PathParameters
    : never;

type ParameterIdentity<Parameter> = Parameter extends {
  name: infer Name extends string;
  in: infer Location extends string;
}
  ? `${Location}:${Location extends "header" ? Lowercase<Name> : Name}`
  : never;

type ResolvedParameter<Parameter, Document> = Parameter extends {
  $ref: infer Ref extends string;
}
  ? ResolvedParameter<ResolveJsonPointer<Document, Ref>, Document>
  : Parameter;

type ParameterSchema<Parameter, Document> = Parameter extends { schema: infer Schema }
  ? OpenApiSchemaType<Schema, Document>
  : Parameter extends { content: infer Content }
    ? ContentBody<Content, Document>
    : unknown;

// Distribute over individual parameters before filtering by location.
type ParameterProperty<Parameter, Location extends string, Document> = Parameter extends {
  name: infer Name extends string;
  in: Location;
}
  ? Parameter extends { required: true } | { in: "path" }
    ? Record<
        Location extends "header" ? Lowercase<Name> : Name,
        ParameterSchema<Parameter, Document>
      >
    : Partial<
        Record<
          Location extends "header" ? Lowercase<Name> : Name,
          ParameterSchema<Parameter, Document>
        >
      >
  : {};

type ParametersForLocation<
  Operation,
  Location extends string,
  Document,
  PathParameters = never,
> = Simplify<
  UnionToIntersection<
    ParameterProperty<
      ResolvedParameter<
        | ParametersOf<Operation>
        | PathParametersNotOverridden<PathParameters, ParametersOf<Operation>, Document>,
        Document
      >,
      Location,
      Document
    >
  >
>;

type RequestBodyOf<Operation, Document> = Operation extends {
  requestBody: infer RequestBody;
}
  ? ResolvedParameter<RequestBody, Document> extends { content: infer Content }
    ? ResolvedParameter<RequestBody, Document> extends { required: true }
      ? ContentBody<Content, Document>
      : ContentBody<Content, Document> | undefined
    : undefined
  : undefined;

type OpenApiRequestForOperation<
  Operation,
  Document,
  PathParameters = never,
> = Operation extends infer CurrentOperation
  ? {
      params: ParametersForLocation<CurrentOperation, "path", Document, PathParameters>;
      query: ParametersForLocation<
        CurrentOperation,
        "query" | "querystring",
        Document,
        PathParameters
      >;
      headers: ParametersForLocation<CurrentOperation, "header", Document, PathParameters>;
      cookies: ParametersForLocation<CurrentOperation, "cookie", Document, PathParameters>;
      body: RequestBodyOf<CurrentOperation, Document>;
    }
  : never;

type OpenApiRequestForOperationId<Document, OperationId extends PropertyKey> = {
  [Path in keyof PathsOf<Document>]: OpenApiRequestForOperation<
    OperationFromPathItem<PathOperations<PathItemAt<Document, Path>>, OperationId>,
    Document,
    ParametersOf<PathItemAt<Document, Path>>
  >;
}[keyof PathsOf<Document>];

export type OpenApiRequestFor<
  Document,
  OperationId extends PropertyKey,
> = OpenApiRequestForOperationId<Document, OperationId>;

export type OpenApiRequestForPath<
  Document,
  Path extends keyof PathsOf<Document>,
  Method extends PropertyKey,
> = OpenApiRequestForOperation<
  OpenApiOperationForPath<Document, Path, Method>,
  Document,
  ParametersOf<PathItemAt<Document, Path>>
>;

type UnionToIntersection<Union> = (Union extends unknown ? (value: Union) => void : never) extends (
  value: infer Intersection,
) => void
  ? Intersection
  : never;

type Simplify<Value> = { [Key in keyof Value]: Value[Key] } & {};

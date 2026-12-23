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

export type ResolveJsonPointer<Root, Ref extends string> = Ref extends `#${infer Fragment}`
  ? ResolveReferenceFragment<Root, Fragment>
  : Root extends { $self: infer Self extends string }
    ? Ref extends `${Self}#${infer Fragment}`
      ? ResolveReferenceFragment<Root, Fragment>
      : unknown
    : unknown;

type ResolveReferenceFragment<Root, Fragment extends string> =
  DecodeUriFragment<Fragment> extends `/${infer Path}` ? ResolvePointerPath<Root, Path> : unknown;

type UriPercentEscape = {
  "%20": " ";
  "%21": "!";
  "%22": '"';
  "%23": "#";
  "%24": "$";
  "%25": "%";
  "%26": "&";
  "%27": "'";
  "%28": "(";
  "%29": ")";
  "%2A": "*";
  "%2B": "+";
  "%2C": ",";
  "%2D": "-";
  "%2E": ".";
  "%2F": "/";
  "%3A": ":";
  "%3B": ";";
  "%3C": "<";
  "%3D": "=";
  "%3E": ">";
  "%3F": "?";
  "%40": "@";
  "%5B": "[";
  "%5C": "\\";
  "%5D": "]";
  "%5E": "^";
  "%5F": "_";
  "%60": "`";
  "%7E": "~";
  "%7B": "{";
  "%7C": "|";
  "%7D": "}";
  "%30": "0";
  "%31": "1";
  "%32": "2";
  "%33": "3";
  "%34": "4";
  "%35": "5";
  "%36": "6";
  "%37": "7";
  "%38": "8";
  "%39": "9";
  "%41": "A";
  "%42": "B";
  "%43": "C";
  "%44": "D";
  "%45": "E";
  "%46": "F";
  "%47": "G";
  "%48": "H";
  "%49": "I";
  "%4A": "J";
  "%4B": "K";
  "%4C": "L";
  "%4D": "M";
  "%4E": "N";
  "%4F": "O";
  "%50": "P";
  "%51": "Q";
  "%52": "R";
  "%53": "S";
  "%54": "T";
  "%55": "U";
  "%56": "V";
  "%57": "W";
  "%58": "X";
  "%59": "Y";
  "%5A": "Z";
  "%61": "a";
  "%62": "b";
  "%63": "c";
  "%64": "d";
  "%65": "e";
  "%66": "f";
  "%67": "g";
  "%68": "h";
  "%69": "i";
  "%6A": "j";
  "%6B": "k";
  "%6C": "l";
  "%6D": "m";
  "%6E": "n";
  "%6F": "o";
  "%70": "p";
  "%71": "q";
  "%72": "r";
  "%73": "s";
  "%74": "t";
  "%75": "u";
  "%76": "v";
  "%77": "w";
  "%78": "x";
  "%79": "y";
  "%7A": "z";
};

type DecodeUriFragment<
  Fragment extends string,
  Decoded extends string = "",
> = Fragment extends `${infer Prefix}%${infer High}${infer Low}${infer Rest}`
  ? `%${Uppercase<High>}${Uppercase<Low>}` extends keyof UriPercentEscape
    ? DecodeUriFragment<
        Rest,
        `${Decoded}${Prefix}${UriPercentEscape[`%${Uppercase<High>}${Uppercase<Low>}`]}`
      >
    : DecodeUriFragment<`${High}${Low}${Rest}`, `${Decoded}${Prefix}%`>
  : `${Decoded}${Fragment}`;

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

type OpenApiOperationFor<Document, OperationId extends PropertyKey> = {
  [Path in keyof PathsOf<Document>]: OperationFromPathItem<
    PathOperations<PathItemAt<Document, Path>>,
    OperationId
  >;
}[keyof PathsOf<Document>];

type ResponsesOf<Operation> = Operation extends {
  responses: infer Responses extends AnyRecord;
}
  ? Responses
  : {};

type ContentBody<
  Content,
  Document,
  Direction extends "request" | "response" = "request",
> = Content extends AnyRecord
  ? Direction extends "response"
    ? DefaultResponseBody<Content, Document>
    : {
        [MediaType in keyof Content]: MediaType extends string
          ? MediaTypeBody<Content[MediaType], Document, MediaType, Direction>
          : never;
      }[keyof Content]
  : undefined;

type DefaultResponseBody<Content, Document> = {
  [MediaType in keyof Content]: MediaType extends string
    ? NormalizeMediaTypeKey<MediaType> extends "application/json"
      ? MediaTypeBody<Content[MediaType], Document, MediaType, "response">
      : never
    : never;
}[keyof Content] extends infer JsonBody
  ? [JsonBody] extends [never]
    ? {
        [MediaType in keyof Content]: MediaType extends string
          ? MediaTypeBody<Content[MediaType], Document, MediaType, "response">
          : never;
      }[keyof Content]
    : JsonBody
  : never;

type NormalizeMediaTypeKey<MediaType extends string> = Lowercase<
  TrimMediaType<MediaType extends `${infer Base};${string}` ? Base : MediaType>
>;

type TrimMediaType<Value extends string> = Value extends ` ${infer Rest}`
  ? TrimMediaType<Rest>
  : Value extends `${infer Rest} `
    ? TrimMediaType<Rest>
    : Value extends `\t${infer Rest}`
      ? TrimMediaType<Rest>
      : Value extends `${infer Rest}\t`
        ? TrimMediaType<Rest>
        : Value extends `\r${infer Rest}`
          ? TrimMediaType<Rest>
          : Value extends `${infer Rest}\r`
            ? TrimMediaType<Rest>
            : Value extends `\n${infer Rest}`
              ? TrimMediaType<Rest>
              : Value extends `${infer Rest}\n`
                ? TrimMediaType<Rest>
                : Value;

type MediaTypeBody<
  Entry,
  Document,
  MediaType extends string = string,
  Direction extends "request" | "response" = "request",
> = Entry extends {
  $ref: infer Ref extends string;
}
  ? MediaTypeBody<ResolveJsonPointer<Document, Ref>, Document, MediaType, Direction>
  : Entry extends { schema: infer Schema }
    ? DirectionalSchemaType<Schema, Document, Direction>
    : Entry extends { example: infer Example }
      ? Example
      : MediaType extends `text/${string}`
        ? string
        : MediaType extends `image/${string}` | `audio/${string}` | `video/${string}`
          ? Uint8Array
          : unknown;

type DirectionalSchemaType<
  Schema,
  Document,
  Direction extends "request" | "response",
> = Schema extends { $ref: infer Ref extends string }
  ? DirectionalSchemaType<ResolveJsonPointer<Document, Ref>, Document, Direction>
  : Schema extends { oneOf: readonly (infer Variant)[] }
    ? DirectionalSchemaType<Variant, Document, Direction> & SchemaLiteralConstraint<Schema>
    : Schema extends { anyOf: readonly (infer Variant)[] }
      ? DirectionalSchemaType<Variant, Document, Direction> & SchemaLiteralConstraint<Schema>
      : Schema extends { nullable: true }
        ?
            | DirectionalSchemaType<Omit<Schema, "nullable">, Document, Direction>
            | (Document extends { openapi: `3.${1 | 2}.${string}` }
                ? never
                : Schema extends { const: unknown } | { enum: readonly unknown[] }
                  ? never
                  : null)
        : Schema extends { const: infer Value }
          ? Value
          : Schema extends { enum: readonly (infer Value)[] }
            ? Value
            : Schema extends { allOf: infer Members extends readonly unknown[] }
              ? DirectionalAllOfType<Members, Document, Direction>
              : Schema extends { type: readonly (infer Type)[] }
                ? Type extends unknown
                  ? Type extends "object"
                    ? DirectionalObjectType<Schema, Document, Direction>
                    : Type extends "array"
                      ? DirectionalArrayType<Schema, Document, Direction>
                      : SchemaType<Type, Schema, Document>
                  : never
                : Schema extends { type: "array" }
                  ? DirectionalArrayType<Schema, Document, Direction>
                  : Schema extends { properties: AnyRecord } | { type: "object" }
                    ? DirectionalObjectType<Schema, Document, Direction>
                    : OpenApiSchemaType<Schema, Document>;

type SchemaLiteralConstraint<Schema> = Schema extends { const: infer Value }
  ? Value
  : Schema extends { enum: readonly (infer Value)[] }
    ? Value
    : unknown;

type DirectionalArrayType<
  Schema,
  Document,
  Direction extends "request" | "response",
> = Schema extends { prefixItems: infer Prefix extends readonly unknown[] }
  ? DirectionalTuple<
      Prefix,
      Schema extends { items: infer Rest } ? Rest : true,
      Schema,
      Document,
      Direction
    >
  : Schema extends { items: infer Items extends readonly unknown[] }
    ? DirectionalTuple<
        Items,
        Schema extends { additionalItems: infer Rest } ? Rest : true,
        Schema,
        Document,
        Direction
      >
    : Schema extends { items: infer Item }
      ? DirectionalSchemaType<Item, Document, Direction>[]
      : unknown[];

type DirectionalTuple<
  Prefix extends readonly unknown[],
  Rest,
  Schema,
  Document,
  Direction extends "request" | "response",
  Items extends unknown[] = [],
  RestItems extends unknown[] = [],
> = Schema extends { minItems: Items["length"] }
  ? DirectionalTuple<Prefix, Rest, Omit<Schema, "minItems">, Document, Direction, Items, RestItems>
  : Schema extends { maxItems: Items["length"] }
    ? AllowedTupleLength<Schema, Items>
    : Prefix extends readonly [infer Head, ...infer Tail]
      ?
          | AllowedTupleLength<Schema, Items>
          | DirectionalTuple<
              Tail,
              Rest,
              Schema,
              Document,
              Direction,
              [...Items, DirectionalSchemaType<Head, Document, Direction>],
              RestItems
            >
      : Rest extends false
        ? AllowedTupleLength<Schema, Items>
        : Schema extends { minItems: number } | { maxItems: number }
          ? RestItems["length"] extends 32
            ? [...Items, ...DirectionalSchemaType<Rest, Document, Direction>[]]
            :
                | AllowedTupleLength<Schema, Items>
                | DirectionalTuple<
                    [],
                    Rest,
                    Schema,
                    Document,
                    Direction,
                    [...Items, DirectionalSchemaType<Rest, Document, Direction>],
                    [...RestItems, unknown]
                  >
          : [...Items, ...DirectionalSchemaType<Rest, Document, Direction>[]];

type DirectionalObjectType<
  Schema,
  Document,
  Direction extends "request" | "response",
> = Schema extends { properties: infer Properties extends AnyRecord }
  ? Simplify<
      DirectionalRequiredProperties<Properties, Schema, Document, Direction> &
        DirectionalOptionalProperties<Properties, Schema, Document, Direction> &
        AdditionalProperties<
          Schema,
          Document,
          DirectionalSchemaType<Properties[keyof Properties], Document, Direction>
        >
    >
  : AdditionalProperties<Schema, Document>;

type DirectionalAllOfType<
  Members extends readonly unknown[],
  Document,
  Direction extends "request" | "response",
> = Members extends readonly [infer Head, ...infer Rest]
  ? DirectionalSchemaType<Head, Document, Direction> &
      DirectionalAllOfType<Rest, Document, Direction>
  : Members extends readonly []
    ? unknown
    : DirectionalSchemaType<Members[number], Document, Direction>;

type IsExcludedDirectionalProperty<
  Property,
  Document,
  Direction extends "request" | "response",
> = Property extends { $ref: infer Ref extends string }
  ? PropertyHasLocalDirectionalFlag<Property, Direction> extends true
    ? true
    : IsExcludedDirectionalProperty<ResolveJsonPointer<Document, Ref>, Document, Direction>
  : PropertyHasLocalDirectionalFlag<Property, Direction> extends true
    ? true
    : Property extends { allOf: readonly (infer Member)[] }
      ? IsExcludedDirectionalProperty<Member, Document, Direction>
      : false;

type PropertyHasLocalDirectionalFlag<
  Property,
  Direction extends "request" | "response",
> = Direction extends "request"
  ? Property extends { readOnly: true }
    ? true
    : false
  : Property extends { writeOnly: true }
    ? true
    : false;

type DirectionalRequiredProperties<
  Properties extends AnyRecord,
  Schema,
  Document,
  Direction extends "request" | "response",
> = {
  [Name in keyof Properties as Name extends RequiredPropertyNames<Schema>
    ? IsExcludedDirectionalProperty<Properties[Name], Document, Direction> extends true
      ? never
      : Name
    : never]-?: DirectionalPropertyType<Properties[Name], Document, Direction>;
};

type DirectionalOptionalProperties<
  Properties extends AnyRecord,
  Schema,
  Document,
  Direction extends "request" | "response",
> = {
  [Name in keyof Properties as Name extends RequiredPropertyNames<Schema>
    ? IsExcludedDirectionalProperty<Properties[Name], Document, Direction> extends true
      ? Name
      : never
    : Name]?: DirectionalPropertyType<Properties[Name], Document, Direction>;
};

type DirectionalPropertyType<
  Property,
  Document,
  Direction extends "request" | "response",
> = Direction extends "request"
  ? IsExcludedDirectionalProperty<Property, Document, "request"> extends true
    ? unknown
    : DirectionalSchemaType<Property, Document, Direction>
  : DirectionalSchemaType<Property, Document, Direction>;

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
        json: ResponseBodyForEntry<ResponsesOf<CurrentOperation>[Status], Document>;
      };
    }[keyof ResponsesOf<CurrentOperation> & PropertyKey]
  : never;

export type OpenApiResponseFor<
  Document,
  OperationId extends PropertyKey,
> = OpenApiResponseForOperation<OpenApiOperationFor<Document, OperationId>, Document>;

type ResponseBodyForEntry<Entry, Document> = Entry extends {
  $ref: infer Ref extends string;
}
  ? ResponseBodyForEntry<ResolveJsonPointer<Document, Ref>, Document>
  : Entry extends { content: infer Content }
    ? ContentBody<Content, Document, "response">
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
  ? DirectionalSchemaType<Schema, Document, "request">
  : Parameter extends { content: infer Content }
    ? ContentBody<Content, Document, "request">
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
      ? ContentBody<Content, Document, "request">
      : ContentBody<Content, Document, "request"> | undefined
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

type UnionToIntersection<Union> = (Union extends unknown ? (value: Union) => void : never) extends (
  value: infer Intersection,
) => void
  ? Intersection
  : never;

type Simplify<Value> = { [Key in keyof Value]: Value[Key] } & {};

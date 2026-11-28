import { Context, Effect, flow, Layer, Option, Schema } from "effect";
import { type HttpBody, HttpClient, type HttpClientError, HttpClientRequest } from "effect/unstable/http";

import { Inputs } from "./Inputs.ts";

export const Asset = Schema.Struct({
  id: Schema.Int,
  name: Schema.String,
  browser_download_url: Schema.String,
});
export type Asset = typeof Asset.Type;

export const Release = Schema.Struct({
  id: Schema.Int,
  tag_name: Schema.String,
  html_url: Schema.String,
  assets: Schema.Array(Asset),
});
export type Release = typeof Release.Type;

export interface CreateRelease {
  readonly tag: string;
  readonly title: string;
  readonly body: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
}

export class ForgeError extends Schema.TaggedError<ForgeError>()("ForgeError", {
  method: Schema.String,
  route: Schema.String,
  status: Schema.Int,
  detail: Schema.String,
}) {
  override get message() {
    return `${this.method} ${this.route} failed with http ${this.status}${this.detail ? `: ${this.detail}` : "."}`;
  }
}

export type ForgeFailure = ForgeError | HttpClientError.HttpClientError | HttpBody.HttpBodyError | Schema.SchemaError;

const ApiMessage = Schema.fromJsonString(Schema.Struct({ message: Schema.String }));

// keeps the api message when the body carries one, and the raw body otherwise.
const describe = (text: string) =>
  Schema.decodeUnknownOption(ApiMessage)(text).pipe(
    Option.map((body) => body.message),
    Option.getOrElse(() => text.trim()),
  ).slice(0, 500);

// a client whose relative routes start at base, failing with the api message on any other status than expected.
export const makeApi = Effect.fnUntraced(function* (base: string, headers: Record<string, string>) {
  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.mapRequest(flow(
      (request) => (request.url.startsWith("/") ? HttpClientRequest.prependUrl(request, base) : request),
      HttpClientRequest.setHeaders(headers),
    )),
  );

  const send = Effect.fnUntraced(function* (request: HttpClientRequest.HttpClientRequest, expected: number) {
    const response = yield* client.execute(request);
    if (response.status === expected) return response;
    return yield* new ForgeError({
      method: request.method,
      route: request.url,
      status: response.status,
      detail: describe(yield* response.text),
    });
  });

  const json = <S extends Schema.Top>(schema: S) =>
    Effect.fnUntraced(function* (request: HttpClientRequest.HttpClientRequest, expected: number) {
      const response = yield* send(request, expected);
      return yield* Schema.decodeUnknownEffect(schema)(yield* response.json);
    });

  return { send, json };
});

// the release endpoints that differ between forgejo and github.
export class Forge extends Context.Service<Forge, {
  getReleaseByTag(tag: string): Effect.Effect<Option.Option<Release>, ForgeFailure>;
  findRelease(tag: string): Effect.Effect<Option.Option<Release>, ForgeFailure>;
  createRelease(options: CreateRelease): Effect.Effect<Release, ForgeFailure>;
  deleteAsset(releaseId: number, assetId: number): Effect.Effect<void, ForgeFailure>;
  uploadAsset(releaseId: number, name: string, file: Blob): Effect.Effect<Asset, ForgeFailure>;
}>()("upload-release-assets/Forge") {
  // github.com is told apart by its host, any other server is taken as forgejo.
  static readonly select = (layers: {
    readonly forgejo: Layer.Layer<Forge, never, HttpClient.HttpClient | Inputs>;
    readonly github: Layer.Layer<Forge, never, HttpClient.HttpClient | Inputs>;
  }) =>
    Layer.unwrap(Effect.gen(function* () {
      const inputs = yield* Inputs;
      return new URL(inputs.serverUrl).hostname === "github.com" ? layers.github : layers.forgejo;
    }));
}

// scans every page of releases, which also finds drafts the tag lookup does not return.
export const scanReleases = Effect.fnUntraced(function* (
  tag: string,
  page: (index: number) => Effect.Effect<ReadonlyArray<Release>, ForgeFailure>,
) {
  for (let index = 1; ; index += 1) {
    const releases = yield* page(index);
    if (releases.length === 0) return Option.none<Release>();
    const found = releases.find((candidate) => candidate.tag_name === tag);
    if (found) return Option.some(found);
  }
});

export const notFound = (error: ForgeError) => (error.status === 404 ? Effect.succeedNone : Effect.fail(error));

// returns the release of a tag, creating it when it does not exist yet.
export const ensureRelease = Effect.fn("ensureRelease")(function* (options: CreateRelease) {
  const forge = yield* Forge;

  let existing = yield* forge.getReleaseByTag(options.tag);
  if (Option.isNone(existing)) existing = yield* forge.findRelease(options.tag);
  if (Option.isSome(existing)) return { release: existing.value, created: false };

  return yield* forge.createRelease(options).pipe(
    Effect.map((release) => ({ release, created: true })),
    // another job may have created the same release in the meantime.
    Effect.catchTag("ForgeError", (error) =>
      error.status === 409 || error.status === 422
        ? forge.findRelease(options.tag).pipe(
          Effect.flatMap(Option.match({
            onNone: () => Effect.fail(error),
            onSome: (release) => Effect.succeed({ release, created: false }),
          })),
        )
        : Effect.fail(error)),
  );
});

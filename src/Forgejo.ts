import { Effect, Layer, Redacted, Schema } from "effect";
import { HttpClientRequest } from "effect/unstable/http";

import { Asset, type CreateRelease, Forge, makeApi, notFound, Release, scanReleases } from "./Forge.ts";
import { Inputs } from "./Inputs.ts";

export const ForgejoLayer = Layer.effect(
  Forge,
  Effect.gen(function* () {
    const inputs = yield* Inputs;
    const { send, json } = yield* makeApi(`${inputs.serverUrl}/api/v1/repos/${inputs.repository}`, {
      accept: "application/json",
      authorization: `token ${Redacted.value(inputs.token)}`,
    });

    const getReleaseByTag = Effect.fn("Forgejo.getReleaseByTag")(function* (tag: string) {
      return yield* json(Release)(HttpClientRequest.get(`/releases/tags/${encodeURIComponent(tag)}`), 200).pipe(
        Effect.asSome,
        Effect.catchTag("ForgeError", notFound),
      );
    });

    const findRelease = Effect.fn("Forgejo.findRelease")((tag: string) =>
      scanReleases(tag, (page) =>
        json(Schema.Array(Release))(HttpClientRequest.get("/releases", { urlParams: { page, limit: 50 } }), 200)));

    const createRelease = Effect.fn("Forgejo.createRelease")(function* (options: CreateRelease) {
      const request = yield* HttpClientRequest.bodyJson(HttpClientRequest.post("/releases"), {
        tag_name: options.tag,
        name: options.title || options.tag,
        body: options.body,
        draft: options.draft,
        prerelease: options.prerelease,
      });
      return yield* json(Release)(request, 201);
    });

    const deleteAsset = Effect.fn("Forgejo.deleteAsset")(function* (releaseId: number, assetId: number) {
      yield* send(HttpClientRequest.delete(`/releases/${releaseId}/assets/${assetId}`), 204);
    });

    const uploadAsset = Effect.fn("Forgejo.uploadAsset")(function* (releaseId: number, name: string, file: Blob) {
      const form = new FormData();
      form.append("attachment", file, name);
      return yield* json(Asset)(
        HttpClientRequest.post(`/releases/${releaseId}/assets`, { urlParams: { name } }).pipe(
          HttpClientRequest.bodyFormData(form),
        ),
        201,
      );
    });

    return Forge.of({ getReleaseByTag, findRelease, createRelease, deleteAsset, uploadAsset });
  }),
);

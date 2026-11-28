import { Effect, Layer, Redacted, Schema } from "effect";
import { HttpBody, HttpClientRequest } from "effect/unstable/http";

import { Asset, type CreateRelease, Forge, makeApi, notFound, Release, scanReleases } from "./Forge.ts";
import { Inputs } from "./Inputs.ts";

export const GitHubLayer = Layer.effect(
  Forge,
  Effect.gen(function* () {
    const inputs = yield* Inputs;
    const { send, json } = yield* makeApi(`https://api.github.com/repos/${inputs.repository}`, {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${Redacted.value(inputs.token)}`,
      "user-agent": "upload-release-assets",
      "x-github-api-version": "2022-11-28",
    });

    const getReleaseByTag = Effect.fn("GitHub.getReleaseByTag")(function* (tag: string) {
      return yield* json(Release)(HttpClientRequest.get(`/releases/tags/${encodeURIComponent(tag)}`), 200).pipe(
        Effect.asSome,
        Effect.catchTag("ForgeError", notFound),
      );
    });

    const findRelease = Effect.fn("GitHub.findRelease")((tag: string) =>
      scanReleases(tag, (page) =>
        json(Schema.Array(Release))(HttpClientRequest.get("/releases", { urlParams: { page, per_page: 100 } }), 200)));

    const createRelease = Effect.fn("GitHub.createRelease")(function* (options: CreateRelease) {
      const request = yield* HttpClientRequest.bodyJson(HttpClientRequest.post("/releases"), {
        tag_name: options.tag,
        name: options.title || options.tag,
        body: options.body,
        draft: options.draft,
        prerelease: options.prerelease,
      });
      return yield* json(Release)(request, 201);
    });

    // assets are deleted outside of their release.
    const deleteAsset = Effect.fn("GitHub.deleteAsset")(function* (_releaseId: number, assetId: number) {
      yield* send(HttpClientRequest.delete(`/releases/assets/${assetId}`), 204);
    });

    // files go to the upload host as the raw body, not as a form.
    const uploadAsset = Effect.fn("GitHub.uploadAsset")(function* (releaseId: number, name: string, file: Blob) {
      return yield* json(Asset)(
        HttpClientRequest.post(`https://uploads.github.com/repos/${inputs.repository}/releases/${releaseId}/assets`, {
          urlParams: { name },
        }).pipe(
          HttpClientRequest.setBody(HttpBody.raw(file, { contentType: "application/octet-stream", contentLength: file.size })),
        ),
        201,
      );
    });

    return Forge.of({ getReleaseByTag, findRelease, createRelease, deleteAsset, uploadAsset });
  }),
);

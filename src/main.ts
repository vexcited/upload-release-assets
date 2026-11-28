import { NodeRuntime, NodePath, NodeFileSystem } from "@effect/platform-node";
import { Cause, Effect, Layer, Logger } from "effect";
import { FetchHttpClient } from "effect/unstable/http";

import { run } from "./Action.ts";
import { Forge } from "./Forge.ts";
import { ForgejoLayer } from "./Forgejo.ts";
import { GitHubLayer } from "./GitHub.ts";
import { Inputs } from "./Inputs.ts";
import { logger, Outputs } from "./Runner.ts";

const ForgeLayer = Forge.select({ forgejo: ForgejoLayer, github: GitHubLayer }).pipe(Layer.provide(FetchHttpClient.layer));

const MainLayer = Layer.mergeAll(ForgeLayer, Outputs.layer).pipe(
  Layer.provideMerge(Inputs.layer),
  Layer.provideMerge(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
);

run.pipe(
  Effect.provide(MainLayer),
  Effect.tapError((error) => Effect.logError(error.message)),
  Effect.tapDefect((defect) => Effect.logError(Cause.pretty(Cause.die(defect)))),
  Effect.provide(Logger.layer([logger])),
  NodeRuntime.runMain({ disableErrorReporting: true }),
);

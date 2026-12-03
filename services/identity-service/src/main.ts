import { validateConfig } from "@lamu/runtime";
import { createIdentityApp } from "./app";
import { recoveryConfig } from "./security/config";
import { mediaConfigOptional } from "./media/cloudinary";
async function main() {
  const config = validateConfig(process.env, "identity");
  const media = mediaConfigOptional(process.env);
  if (!media)
    process.stderr.write(
      "Media disabled: CLOUDINARY_* unset, upload endpoints not registered\n",
    );
  const app = await createIdentityApp(
    config,
    undefined,
    {},
    recoveryConfig(process.env),
    media ? { config: media } : undefined,
  );
  await app.listen(config.port, "0.0.0.0");
}
main().catch((error: unknown) => {
  process.stderr.write(
    "Identity startup failed: " +
      (error instanceof Error ? error.message : String(error)) +
      "\n",
  );
  process.exitCode = 1;
});

import { z } from "zod";
import { analysisSchema } from "../src/domain/schema";
process.stdout.write(
  JSON.stringify(z.toJSONSchema(analysisSchema), null, 2) + "\n",
);

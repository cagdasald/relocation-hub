// Loads the shared country and visa-route catalogue.
//   bun run seed                  -> adds what is new in seed/catalogue.json; never overwrites or deletes
//   bun run seed --overwrite      -> also replaces existing countries and routes with the file's values
//   bun run seed <file> <email>   -> also imports a personal backup file for that user
import { eq } from "drizzle-orm";
import { loadCatalogue, syncCatalogue } from "./catalogue";
import { db, schema } from "./db/client";
import { importData } from "./services";

const args = process.argv.slice(2);
const overwrite = args.includes("--overwrite");
const [file, email] = args.filter((a) => !a.startsWith("--"));

// Running it by hand always applies the file, even when its version was synced before.
console.log("Katalog:", syncCatalogue(loadCatalogue(), { overwrite, force: true }));

if (file && email) {
  const user = db.select().from(schema.users).where(eq(schema.users.email, email.toLowerCase())).get();
  if (!user) throw new Error(`Kullanıcı yok: ${email}`);
  console.log("Kişisel veri:", importData(user.id, await Bun.file(file).json(), false));
}

import { expect, test } from '../../fixtures';
import { PROBE_FIELD, addProbeField, catAttributes } from './schema-restore';

// `changesSchema` with the default `file` scope: the file ends with the field still in the schema.
// schema-restore-3 checks that the next file starts without it.
test.use({ changesSchema: true });

test('a file that changes the schema leaves it changed until its end', async ({
  page,
  server,
  storageStates,
}) => {
  await addProbeField(page);

  expect(await catAttributes(server, storageStates.admin)).toHaveProperty(PROBE_FIELD);
});

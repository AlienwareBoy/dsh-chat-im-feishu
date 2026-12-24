import { withUserAccessToken } from '@larksuiteoapi/node-sdk';
import { fail } from '../../../cli/catalog.mjs';
// Grants are host-managed and refer only to a vault entry, never to a token supplied by the command.
export async function callerRequest(client, token, actorId, signal) {
  if (!token) fail('CALLER_AUTHORIZATION_REQUIRED');
  const options = { ...withUserAccessToken(token), signal };
  const result = await client.authen.v1.userInfo.get({}, options);
  if (result?.code !== 0 || result.data?.open_id !== actorId)
    fail('CALLER_IDENTITY_MISMATCH');
  return options;
}

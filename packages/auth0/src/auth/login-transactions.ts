import { randomBytes } from "node:crypto";
import type { ExtendedSimulationStore } from "../store/index.ts";
import type { AuthorizationCode, LoginTransaction } from "../store/entities.ts";

// A login on the hosted page is a transaction that /authorize opens and the page carries as its
// `state`, as Auth0's own login page does. The callback turns it into an opaque code, which
// /oauth/token redeems for the user and the authorization request.

const randomId = (bytes: number) => randomBytes(bytes).toString("base64url");

export const openTransaction = (
  store: ExtendedSimulationStore,
  authorizeQuery: Record<string, unknown>,
): string => {
  let id = randomId(16);
  store.store.dispatch(
    store.actions.batchUpdater([store.schema.transactions.add({ [id]: { id, authorizeQuery } })]),
  );
  return id;
};

export const findTransaction = (
  store: ExtendedSimulationStore,
  id: string,
): LoginTransaction | undefined => {
  let transaction = store.schema.transactions.selectById(store.store.getState(), { id });
  // the table is a plain object, so a key such as "toString" finds an inherited property
  return transaction?.id === id ? transaction : undefined;
};

// a caller driving the login endpoints directly, without /authorize, names its own transaction
export const recordLogin = (store: ExtendedSimulationStore, id: string, username: string) => {
  store.store.dispatch(
    store.actions.batchUpdater([store.schema.transactions.patch({ [id]: { id, username } })]),
  );
};

export const issueCode = (
  store: ExtendedSimulationStore,
  grant: Omit<AuthorizationCode, "code">,
): string => {
  let code = randomId(32);
  store.store.dispatch(
    store.actions.batchUpdater([
      store.schema.authorizationCodes.add({ [code]: { ...grant, code } }),
    ]),
  );
  return code;
};

// a code can be exchanged once, as in Auth0:
// https://support.auth0.com/center/s/article/auth0-oauth-2-0-authorization-code-expiry-time-and-one-time-use-controls
export const redeemCode = (
  store: ExtendedSimulationStore,
  code: string,
): AuthorizationCode | undefined => {
  let found = store.schema.authorizationCodes.selectById(store.store.getState(), { id: code });
  // as for transactions, only an entry stored under this code
  let grant = found?.code === code ? found : undefined;
  if (grant) {
    store.store.dispatch(
      store.actions.batchUpdater([store.schema.authorizationCodes.remove([code])]),
    );
  }
  return grant;
};

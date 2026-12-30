import type { OpenAPI3 } from 'openapi-typescript';

const pages = new Set([
  'Order.payment_url',
  'CheckoutSession.url',
  'BillingEntry.url',
  'PortalSession.url',
  'OrganisationBillingOperation.confirmation_url',
  'MemberSubscription.manage_url',
  'SubscriptionSource.manage_url',
  'MemberDeletionStatus.cancel_url',
  'MemberDeletionAccepted.cancel_url',
  'DeletionBlocker.resolve_url',
  'Announcement.link',
  'InboxMessage.link',
  'ApiVersion.documentation',
  'ApiVersion.successor',
  'createMeCheckoutSession 409.payment_url',
  'createMeCheckoutSession 409.manage_url',
  'intentsMeStorePurchase 409.payment_url',
  'createMeDeletion 403.verify_url',
  'createMeTrial 403.verify_url',
  'deleteMeSession 403.verify_url',
  'end-othersMeSession 403.verify_url',
  'changeMeSubscription 403.verify_url',
  'resumeMeSubscription 403.verify_url',
]);
const nonPages = new Set([
  'CheckoutSession.success_url',
  'CheckoutSession.cancel_url',
  'PortalSession.return_url',
  'Problem.type',
  'RealtimePollingConnection.events_url',
  'RealtimeHubConnection.url',
  'RealtimeHubToken.url',
  'OfrepEventStream.url',
  'OfrepEventStream.endpoint.origin',
]);

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Follow one pointer at a time: a schema may constrain a reference with sibling keywords.
function target(document: OpenAPI3, ref: string): unknown {
  if (!ref.startsWith('#/')) throw new Error(`Expected a local schema reference, received ${ref}`);
  let value: unknown = document;
  for (const part of decodeURIComponent(ref.slice(2)).split('/')) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
    if (!object(value) && !Array.isArray(value)) throw new Error(`Cannot resolve ${ref}`);
    if (!Object.hasOwn(value, key)) throw new Error(`Cannot resolve ${ref}`);
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

export function inventory(document: OpenAPI3, schema: unknown, location: string) {
  const unclassified = new Set<string>();
  const active = new Set<string>();
  let page = false;
  let sensitiveCredential = false;

  // A reference changes where child properties are defined, but annotations still describe the original field.
  function visit(node: unknown, owner: string, property?: { name: string; field: string }): void {
    if (Array.isArray(node)) {
      for (const child of node) visit(child, owner, property);
      return;
    }
    if (!object(node)) return;
    if (property) {
      const { field, name } = property;
      if (pages.has(field)) page = true;
      else if (
        !nonPages.has(field) &&
        (/(?:^url$|^link$|_url$|_uri$)/i.test(name) ||
          (typeof node.format === 'string' && /^uri$/i.test(node.format)) ||
          (typeof node.description === 'string' && /absolute\s+URL/i.test(node.description)))
      )
        unclassified.add(field);
      if ((name === 'auth' || name === 'access_token') && node['x-aio-sensitive'] === true) {
        sensitiveCredential = true;
      }
    }
    if (typeof node.$ref === 'string' && !active.has(node.$ref)) {
      const ref = node.$ref;
      active.add(ref);
      const component = /^#\/components\/schemas\/([^/]+)$/.exec(ref)?.[1];
      visit(target(document, ref), component ?? owner, property);
      active.delete(ref);
    }
    if (object(node.properties)) {
      for (const [name, child] of Object.entries(node.properties)) {
        const field = `${owner}.${name}`;
        visit(child, field, { name, field });
      }
    }
    for (const key of ['oneOf', 'anyOf', 'allOf', 'if', 'then', 'else']) visit(node[key], owner, property);
    for (const key of ['items', 'prefixItems', 'contains', 'additionalProperties', 'unevaluatedProperties'])
      visit(node[key], `${owner}[]`);
    for (const key of ['patternProperties', 'dependentSchemas']) {
      const entries = node[key];
      if (object(entries))
        for (const child of Object.values(entries)) visit(child, key === 'patternProperties' ? `${owner}[]` : owner);
    }
  }
  visit(schema, location);
  return { page, sensitiveCredential, unclassified: [...unclassified] };
}

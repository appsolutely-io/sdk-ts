import { target, unsupported } from './operations.ts';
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

export function classifications(): Set<string> {
  return new Set([...pages, ...nonPages]);
}

export function inventory(document: OpenAPI3, schema: unknown, location: string, unused: Set<string>) {
  const unclassified = new Set<string>();
  const active = new Set<string>();
  let page = false;
  let sensitive = false;
  let uri = false;

  // References change the owner of child properties, not the name of the field being classified.
  function visit(node: unknown, owner: string, field: string, name: string): void {
    if (typeof node === 'boolean') return;
    const place = `${location} (${owner})`;
    if (!object(node)) unsupported(place, 'schema shape');
    const address = typeof node.format === 'string' && /^uri(?:-reference)?$/i.test(node.format);
    if (address) uri = true;
    if (node['x-aio-sensitive'] === true) sensitive = true;
    unused.delete(field);
    if (pages.has(field)) page = true;
    else if (
      !nonPages.has(field) &&
      (address ||
        /(?:^url$|^link$|_url$|_uri$)/i.test(name) ||
        (typeof node.description === 'string' && /absolute\s+URL/i.test(node.description)))
    )
      unclassified.add(field);

    for (const [key, value] of Object.entries(node)) {
      switch (key) {
        case '$ref': {
          if (typeof value !== 'string') unsupported(place, key);
          if (active.has(value)) break;
          active.add(value);
          const component = /^#\/components\/schemas\/([^/]+)$/.exec(value)?.[1];
          visit(target(document, value, place), component ?? owner, field, name);
          active.delete(value);
          break;
        }
        case 'properties':
          if (!object(value)) unsupported(place, key);
          for (const [child, nested] of Object.entries(value)) {
            const path = `${owner}.${child}`;
            visit(nested, path, path, child);
          }
          break;
        case 'oneOf':
        case 'anyOf':
        case 'allOf':
          if (!Array.isArray(value)) unsupported(place, key);
          for (const child of value) visit(child, owner, field, name);
          break;
        case 'not':
          visit(value, owner, field, name);
          break;
        case 'items':
        case 'additionalProperties':
          visit(value, `${owner}[]`, field, name);
          break;
        case 'type':
        case 'format':
        case 'description':
        case 'x-aio-sensitive':
        case 'required':
        case 'enum':
        case 'const':
        case 'default':
        case 'pattern':
        case 'minItems':
        case 'maxItems':
        case 'minLength':
        case 'maxLength':
        case 'minimum':
        case 'maximum':
          break;
        default:
          unsupported(place, key);
      }
    }
  }
  if (schema !== undefined) visit(schema, location, location, location);
  return { page, sensitive, uri, unclassified: [...unclassified] };
}

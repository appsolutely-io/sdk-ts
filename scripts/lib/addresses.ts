import { target } from './route-shape.ts';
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

export function classifications(): Set<string> {
  return new Set([...pages, ...nonPages]);
}

function describesAddress(description: unknown): boolean {
  return typeof description === 'string' && /absolute\s+URL/i.test(description);
}

export function inventory(
  document: OpenAPI3,
  schema: unknown,
  location: string,
  unused: Set<string>,
  header?: { name: string; description: string | undefined },
) {
  const unclassified = new Set<string>();
  const active = new Set<string>();
  let page = false;
  let sensitive = false;
  let uri = false;
  let headerHint =
    header !== undefined && (describesAddress(header.description) || /^(?:content-)?location$/i.test(header.name));

  // References change the owner of child properties, not the name of the field being classified.
  function visit(node: unknown, owner: string, field: string, name: string): void {
    const value = typeof node === 'boolean' ? {} : (node as Record<string, unknown>);
    const address = value.format === 'uri' || value.format === 'uri-reference';
    const hint =
      address || /(?:^url$|^link$|_url$|_uri$)/i.test(name.replaceAll('-', '_')) || describesAddress(value.description);
    if (header && hint) headerHint = true;
    if (field === location && value.format === 'uri') uri = true;
    if (value['x-aio-sensitive'] === true) sensitive = true;
    if (!header) {
      unused.delete(field);
      if (pages.has(field)) page = true;
      else if (!nonPages.has(field) && hint) unclassified.add(field);
    }
    if (typeof value.$ref === 'string') {
      const ref = value.$ref;
      // A recursive component can expose a scalar address under a different property.
      const edge = JSON.stringify([ref, field]);
      if (active.has(edge)) return;
      active.add(edge);
      const component = /^#\/components\/schemas\/([^/]+)$/.exec(ref)?.[1];
      visit(target(document, ref, location), component ?? ref, field, name);
      active.delete(edge);
    }
    for (const [child, nested] of Object.entries(value.properties ?? {})) {
      const path = `${owner}.${child}`;
      visit(nested, path, path, child);
    }
    for (const branches of [value.oneOf, value.anyOf, value.allOf]) {
      if (Array.isArray(branches)) for (const child of branches) visit(child, owner, field, name);
    }
    if (value.not !== undefined) visit(value.not, owner, field, name);
    for (const child of [value.items, value.additionalProperties]) {
      if (child !== undefined) visit(child, `${owner}[]`, field, name);
    }
  }
  if (schema !== undefined) visit(schema, location, location, header?.name ?? location);
  if (header && (pages.has(location) || nonPages.has(location) || (headerHint && !uri))) {
    throw new Error(
      `${location}: declare format: uri in the document for address headers. Remove manual header classifications.`,
    );
  }
  return { page, sensitive, uri, unclassified: [...unclassified] };
}

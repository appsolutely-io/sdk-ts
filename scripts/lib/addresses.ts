import type { Node } from './grammar.ts';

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
  'OfrepEventStream.endpoint.requestUri',
]);

export function classifications(): Set<string> {
  return new Set([...pages, ...nonPages]);
}

type Schema = Node<'Input' | 'Output' | 'Map value' | 'Path value' | 'Query value' | 'Header value'>;

const describesAddress = (description: string | null): boolean => /\bURLs?\b/i.test(description ?? '');

/** Whether the last word of a camelCase, snake_case or hyphenated name says that the value is an address. */
export function namesAddress(name: string): boolean {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z])([A-Z][a-z]{2})/g, '$1_$2');
  return /(?:^|[^a-z0-9])(?:url|uri|link|href)s?[^a-z0-9]*$/i.test(words);
}

export function headerNamesAddress(name: string, { description, schema }: Node<'Header'>): boolean {
  return (
    /^(?:content-)?location$/i.test(name) ||
    namesAddress(name) ||
    describesAddress(description) ||
    describesAddress(schema?.description ?? null)
  );
}

/** Walks one body or parameter. A referenced component owns its properties, but the referring field keeps its name. */
export function inventory(root: Schema | null, location: string, unused: Set<string>, rootName = '') {
  const unclassified = new Set<string>();
  let page = false;
  let sensitive = false;

  function visit(node: Schema, owner: string, field: string, name: string): void {
    if (node.sensitive) sensitive = true;
    unused.delete(field);
    if (pages.has(field)) page = true;
    else if (
      !nonPages.has(field) &&
      (node.format === 'uri' || namesAddress(name) || describesAddress(node.description))
    )
      unclassified.add(field);
    if (node.target) visit(node.target.schema, node.target.component, field, name);
    for (const [child, nested] of node.properties ?? []) visit(nested, `${owner}.${child}`, `${owner}.${child}`, child);
    for (const branch of [...(node.allOf ?? []), ...(node.oneOf ?? [])]) visit(branch, owner, field, name);
    if (node.items) visit(node.items, `${owner}[]`, field, name);
    if (typeof node.values === 'object' && node.values) visit(node.values, `${owner}[]`, field, name);
  }
  if (root) visit(root, location, location, rootName);
  return { page, sensitive, unclassified: [...unclassified] };
}

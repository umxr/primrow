/**
 * A small part of the Shopify Admin API. It executes each query against the objects of a test, so
 * that the tests do not depend on how the import writes its queries. A field that a test store does
 * not have is an error, because a real Shopify also refuses an unknown field.
 */
import {
  type ArgumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  Kind,
  type OperationDefinitionNode,
  parse,
  type SelectionSetNode,
  type ValueNode,
} from "graphql";

/** A field is a value, a list, a `Connection`, or a function of the arguments. */
export type Entity = { [field: string]: unknown };
type Arguments = Record<string, unknown>;

export class Connection {
  readonly items: () => Iterable<Entity>;
  /** For a list in the order of a number. Then a cursor stays correct when the list changes. */
  readonly numberOf: ((item: Entity) => number) | undefined;
  constructor(
    items: readonly Entity[] | (() => Iterable<Entity>),
    numberOf?: (item: Entity) => number,
  ) {
    this.items = typeof items === "function" ? items : () => items;
    this.numberOf = numberOf;
  }
}

/** The answer of Shopify for a query that it refuses. */
export class Refusal extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

function toValue(node: ValueNode, variables: Arguments): unknown {
  switch (node.kind) {
    case Kind.VARIABLE:
      return variables[node.name.value];
    case Kind.INT:
    case Kind.FLOAT:
      return Number(node.value);
    case Kind.NULL:
      return null;
    case Kind.LIST:
      return node.values.map((value) => toValue(value, variables));
    case Kind.OBJECT:
      return Object.fromEntries(
        node.fields.map(({ name, value }) => [name.value, toValue(value, variables)]),
      );
    default:
      return node.value;
  }
}

const toArguments = (nodes: readonly ArgumentNode[] = [], variables: Arguments): Arguments =>
  Object.fromEntries(nodes.map(({ name, value }) => [name.value, toValue(value, variables)]));

class Query {
  readonly operation: OperationDefinitionNode;
  readonly #fragments: Map<string, FragmentDefinitionNode>;
  readonly #variables: Arguments;

  constructor(text: string, variables: Arguments = {}) {
    const { definitions } = parse(text);
    const operation = definitions.find((node) => node.kind === Kind.OPERATION_DEFINITION);
    if (!operation) throw new Refusal("No operation", "INVALID");
    this.operation = operation;
    this.#variables = variables;
    this.#fragments = new Map(
      definitions
        .filter((node) => node.kind === Kind.FRAGMENT_DEFINITION)
        .map((node) => [node.name.value, node]),
    );
  }

  /** The fields that apply to an object of this type. */
  fields(set: SelectionSetNode | undefined, typename?: unknown): FieldNode[] {
    return (set?.selections ?? []).flatMap((selection) => {
      if (selection.kind === Kind.FIELD) return [selection];
      const fragment =
        selection.kind === Kind.INLINE_FRAGMENT
          ? selection
          : this.#fragments.get(selection.name.value);
      const condition = fragment?.typeCondition?.name.value;
      const applies = typename === undefined || !condition || condition === typename;
      return applies ? this.fields(fragment?.selectionSet, typename) : [];
    });
  }

  arguments(field: FieldNode): Arguments {
    return toArguments(field.arguments, this.#variables);
  }

  read(entity: Entity, field: FieldNode): unknown {
    const name = field.name.value;
    if (name === "__typename") return entity.__typename ?? "Unknown";
    if (!(name in entity)) {
      throw new Refusal(`The false Shopify has no field "${name}"`, "undefinedField");
    }
    const value = entity[name];
    return typeof value === "function" ? value.call(entity, this.arguments(field)) : value;
  }
}

const keyOf = (field: FieldNode) => (field.alias ?? field.name).value;

function select(query: Query, value: unknown, field: FieldNode): unknown {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map((item) => select(query, item, field));
  if (value instanceof Connection) return selectPage(query, value, field);
  if (!field.selectionSet) return value;
  const entity = value as Entity;
  return Object.fromEntries(
    query
      .fields(field.selectionSet, entity.__typename)
      .map((child) => [keyOf(child), select(query, query.read(entity, child), child)]),
  );
}

/** The cursor of an item is its number, or else its position. */
function selectPage(query: Query, connection: Connection, field: FieldNode) {
  const { first, after } = query.arguments(field);
  if (typeof first !== "number" || first > 250) {
    throw new Refusal("A connection needs `first`, with 250 at most", "INVALID");
  }
  const { numberOf } = connection;
  const all = [...connection.items()];
  const next = numberOf ? all.findIndex((item) => numberOf(item) > Number(after)) : Number(after);
  const start = !after ? 0 : next < 0 ? all.length : next;
  const page = all.slice(start, start + first);
  const end = start + page.length;
  const cursorOf = (index: number) => {
    const item = page[index];
    return String(numberOf && item ? numberOf(item) : start + index + 1);
  };
  return Object.fromEntries(
    query.fields(field.selectionSet).map((child) => {
      const name = child.name.value;
      if (name === "nodes") return [keyOf(child), select(query, page, child)];
      if (name === "edges") {
        const edges = page.map((node, index) => ({ node, cursor: cursorOf(index) }));
        return [keyOf(child), select(query, edges, child)];
      }
      const endCursor = page.length ? cursorOf(page.length - 1) : null;
      const pageInfo = { hasNextPage: end < all.length, endCursor };
      return [keyOf(child), select(query, pageInfo, child)];
    }),
  );
}

export async function execute(text: string, variables: Arguments, root: Entity) {
  const query = new Query(text, variables);
  const data: Record<string, unknown> = {};
  for (const field of query.fields(query.operation.selectionSet)) {
    data[keyOf(field)] = select(query, await query.read(root, field), field);
  }
  return data;
}

const nodeOf = (query: Query, field: FieldNode): FieldNode | undefined => {
  for (const child of query.fields(field.selectionSet)) {
    if (child.name.value === "nodes") return child;
    if (child.name.value === "edges") {
      return query.fields(child.selectionSet).find(({ name }) => name.value === "node");
    }
  }
  return undefined;
};

/** Counts the connections, and refuses a query that a bulk operation cannot execute. */
function countConnections(query: Query, field: FieldNode, depth = 0): number {
  if (depth > 2) throw new Refusal("Connections are more than two levels deep", "INVALID");
  const node = nodeOf(query, field);
  return query
    .fields((node ?? field).selectionSet)
    .reduce(
      (count, child) =>
        count + countConnections(query, child, nodeOf(query, child) ? depth + 1 : depth),
      node ? 1 : 0,
    );
}

function* toLines(
  query: Query,
  connection: Connection,
  field: FieldNode,
  parentId?: unknown,
): Generator<Entity> {
  const node = nodeOf(query, field);
  if (!node) throw new Refusal("A connection needs `edges { node }`", "INVALID");
  for (const entity of connection.items()) {
    const line: Entity = {};
    const nested: [Connection, FieldNode][] = [];
    for (const child of query.fields(node.selectionSet, entity.__typename)) {
      const value = query.read(entity, child);
      if (value instanceof Connection) nested.push([value, child]);
      else line[keyOf(child)] = select(query, value, child);
    }
    yield parentId === undefined ? line : { ...line, __parentId: parentId };
    for (const [children, child] of nested) yield* toLines(query, children, child, entity.id);
  }
}

/**
 * Gives the lines of a bulk operation. Without `groupObjects`, Shopify does not promise that the
 * variants of a product follow the product, so here they come after all products.
 */
export function executeBulk(text: string, groupObjects: boolean, root: Entity): Iterable<Entity> {
  const query = new Query(text);
  const [field, ...others] = query.fields(query.operation.selectionSet);
  if (!field || others.length > 0) throw new Refusal("Use one top-level field", "INVALID");
  if (countConnections(query, field) > 5) throw new Refusal("More than 5 connections", "INVALID");
  const connection = query.read(root, field);
  if (!(connection instanceof Connection)) throw new Refusal("Use a connection", "INVALID");
  const lines = toLines(query, connection, field);
  if (groupObjects) return lines;
  const all = [...lines];
  return [...all.filter((line) => !line.__parentId), ...all.filter((line) => line.__parentId)];
}

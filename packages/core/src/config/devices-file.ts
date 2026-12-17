// Devices in workspace/devices.yaml, edited from the app: custom sizes and
// Android devices (the Android tab: their name, profile, Android version and
// settings) added, changed and removed. The file keeps its comments and every
// other device as it was.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DevicesFileSchema, type DeviceConfig } from '@pwt/shared';
import { isMap, isSeq, parseDocument, stringify, type Document, type YAMLMap, type YAMLSeq } from 'yaml';
import { BadRequestError, NotFoundError } from '../errors.ts';
import { DEFAULT_DEVICES, deviceForSize } from './devices.ts';

/** An Android device as the Android tab edits it. */
export interface AndroidDeviceInput {
  name: string;
  profile: string;
  version: number;
  fontScale: number;
  dark: boolean;
  landscape: boolean;
}

/** Adds an Android device, or changes one (its id stays). Its settings are written only when they aren't the default. */
export function saveAndroidDevice(root: string, input: AndroidDeviceInput, id?: string): DeviceConfig {
  const { doc, list } = open(root);
  const android = {
    profile: input.profile,
    version: input.version,
    ...(input.fontScale !== 1 ? { fontScale: input.fontScale } : {}),
    ...(input.dark ? { dark: true } : {}),
    ...(input.landscape ? { landscape: true } : {}),
  };
  const node = doc.createNode(android) as YAMLMap;
  // As the file writes them: one line per device's settings.
  node.flow = true;
  if (id) {
    const item = find(list, id);
    if (!isMap(item.get('android'))) throw new BadRequestError(`"${id}" isn't an Android device`);
    item.set('name', input.name);
    item.set('android', node);
    save(root, doc);
    return { id, name: input.name, android: { ...android, fontScale: input.fontScale, dark: input.dark, landscape: input.landscape } };
  }
  const newId = freeId(list, slug(input.name) || 'android');
  const item = doc.createNode({ id: newId, name: input.name }) as YAMLMap;
  item.set('android', node);
  list.add(item);
  save(root, doc);
  return { id: newId, name: input.name, android: { ...android, fontScale: input.fontScale, dark: input.dark, landscape: input.landscape } };
}

export interface SizeInput {
  name: string;
  width: number;
  height: number;
  type: 'phone' | 'tablet' | 'desktop';
}

/** A custom size: a browser that size; phones and tablets with touch and a mobile browser's user agent. */
export function addSize(root: string, size: SizeInput): DeviceConfig {
  const { doc, list } = open(root);
  const id = freeId(list, slug(size.name) || `size-${size.width}x${size.height}`);
  const mobile = deviceForSize(size);
  const device: DeviceConfig = {
    id,
    name: size.name,
    viewport: { width: size.width, height: size.height },
    category: size.type,
    ...(size.type !== 'desktop'
      ? { isMobile: true, hasTouch: true, deviceScaleFactor: mobile.deviceScaleFactor, ...(mobile.userAgent ? { userAgent: mobile.userAgent } : {}) }
      : {}),
  };
  const node = doc.createNode(device) as YAMLMap;
  (node.get('viewport') as YAMLMap).flow = true;
  list.add(node);
  save(root, doc);
  return device;
}

export function removeDevice(root: string, id: string) {
  const { doc, list } = open(root);
  list.items.splice(list.items.indexOf(find(list, id)), 1);
  save(root, doc);
}

function open(root: string): { doc: Document; list: YAMLSeq } {
  const file = path.join(root, 'devices.yaml');
  // No file yet: the devices the app uses without one, written out.
  const doc = existsSync(file) ? parseDocument(readFileSync(file, 'utf8')) : parseDocument(`# Device profiles for the live view and routines.\n${stringify({ devices: DEFAULT_DEVICES })}`);
  const list = doc.get('devices');
  if (!isSeq(list)) throw new BadRequestError('devices.yaml has no "devices:" list');
  return { doc, list };
}

/** The id itself when free, else id-2, id-3… */
function freeId(list: YAMLSeq, base: string): string {
  const taken = new Set(list.items.map((item) => (isMap(item) ? String(item.get('id')) : '')));
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

function find(list: YAMLSeq, id: string): YAMLMap {
  const item = list.items.find((i) => isMap(i) && i.get('id') === id);
  if (!item || !isMap(item)) throw new NotFoundError(`no device "${id}" in devices.yaml`);
  return item;
}

function save(root: string, doc: Document) {
  // What's written must still be a valid devices file.
  const parsed = DevicesFileSchema.safeParse(doc.toJS());
  if (!parsed.success) throw new BadRequestError(`devices.yaml would be invalid: ${parsed.error.issues[0]?.message}`);
  writeFileSync(path.join(root, 'devices.yaml'), doc.toString({ lineWidth: 0 }));
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

const MAX_DIMENSION = 16_384;
const MAX_PIXELS = 16_777_216;
const MAX_HISTORY_BYTES = 32 * 1024 * 1024;
const MAX_RASTER_WORK = 64 * 1024 * 1024;
const MAX_POINTS = 65_536;
const MAX_COORDINATE = 1_000_000;
const MAX_BRUSH_SIZE = 32_768;
const MIN_VIEW_SCALE = 0.0001;
const MAX_VIEW_SCALE = 10_000;

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateKeys(value, allowedKeys, label) {
  if (!isRecord(value)) throw new TypeError(`${label} must be an object`);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !allowedKeys.includes(key)) {
      throw new TypeError(`${label} contains an unsupported field`);
    }
  }
}

function finiteNumber(value, label, min = -MAX_COORDINATE, max = MAX_COORDINATE) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${label} must be a finite number in range`);
  }
  return value;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function validateOptions(input, allowedKeys, defaults, label) {
  const options = input === undefined ? {} : input;
  validateKeys(options, allowedKeys, label);
  const result = { ...defaults, ...options };
  if (result.mode !== "add" && result.mode !== "erase") {
    throw new TypeError(`${label}.mode must be add or erase`);
  }
  finiteNumber(result.opacity, `${label}.opacity`, 0, 1);
  return result;
}

function makeBox(left, top, right, bottom, width, height) {
  const box = {
    left: clamp(left, 0, width),
    top: clamp(top, 0, height),
    right: clamp(right, 0, width),
    bottom: clamp(bottom, 0, height)
  };
  box.width = Math.max(0, box.right - box.left);
  box.height = Math.max(0, box.bottom - box.top);
  box.area = box.width * box.height;
  return box.area ? box : null;
}

function brushBox(ax, ay, bx, by, radius, width, height) {
  return makeBox(
    Math.floor(Math.min(ax, bx) - radius - 0.5),
    Math.floor(Math.min(ay, by) - radius - 0.5),
    Math.ceil(Math.max(ax, bx) + radius - 0.5) + 1,
    Math.ceil(Math.max(ay, by) + radius - 0.5) + 1,
    width,
    height
  );
}

function rectangleBox(rect, width, height) {
  return makeBox(
    Math.ceil(rect.x - 0.5),
    Math.ceil(rect.y - 0.5),
    Math.ceil(rect.x + rect.width - 0.5),
    Math.ceil(rect.y + rect.height - 0.5),
    width,
    height
  );
}

function actionBox(action, width, height) {
  if (action.type === "rectangle") return rectangleBox(action.rect, width, height);
  const radius = action.size / 2;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let index = 0; index < action.points.length; index += 2) {
    minX = Math.min(minX, action.points[index]);
    minY = Math.min(minY, action.points[index + 1]);
    maxX = Math.max(maxX, action.points[index]);
    maxY = Math.max(maxY, action.points[index + 1]);
  }
  return brushBox(minX, minY, maxX, maxY, radius, width, height);
}

function copyRegion(mask, imageWidth, box) {
  const copy = new Uint8Array(box.area);
  for (let row = 0; row < box.height; row += 1) {
    const sourceOffset = (box.top + row) * imageWidth + box.left;
    copy.set(mask.subarray(sourceOffset, sourceOffset + box.width), row * box.width);
  }
  return copy;
}

function restoreRegion(mask, imageWidth, box, snapshot) {
  for (let row = 0; row < box.height; row += 1) {
    const destinationOffset = (box.top + row) * imageWidth + box.left;
    mask.set(snapshot.subarray(row * box.width, (row + 1) * box.width), destinationOffset);
  }
}

function strokeCoverage(distance, radius, hardness) {
  if (distance > radius) return 0;
  if (hardness === 1) return 255;
  const innerRadius = radius * hardness;
  if (distance <= innerRadius) return 255;
  return Math.round(255 * (radius - distance) / (radius - innerRadius));
}

function rasterizeStroke(action, box, coverage) {
  const radius = action.size / 2;
  const segmentCount = Math.max(1, action.points.length / 2 - 1);
  let work = 0;

  for (let segment = 0; segment < segmentCount; segment += 1) {
    const first = segment * 2;
    const second = action.points.length === 2 ? first : first + 2;
    const ax = action.points[first];
    const ay = action.points[first + 1];
    const bx = action.points[second];
    const by = action.points[second + 1];
    const segmentBox = brushBox(ax, ay, bx, by, radius, box.right, box.bottom);
    if (!segmentBox) continue;
    const clipped = {
      left: Math.max(box.left, segmentBox.left),
      top: Math.max(box.top, segmentBox.top),
      right: Math.min(box.right, segmentBox.right),
      bottom: Math.min(box.bottom, segmentBox.bottom)
    };
    clipped.width = Math.max(0, clipped.right - clipped.left);
    clipped.height = Math.max(0, clipped.bottom - clipped.top);
    work += clipped.width * clipped.height;
    if (work > MAX_RASTER_WORK) throw new RangeError("stroke exceeds raster work limit");

    const dx = bx - ax;
    const dy = by - ay;
    const lengthSquared = dx * dx + dy * dy;
    for (let y = clipped.top; y < clipped.bottom; y += 1) {
      const py = y + 0.5;
      for (let x = clipped.left; x < clipped.right; x += 1) {
        const px = x + 0.5;
        const t = lengthSquared === 0 ? 0 : clamp(((px - ax) * dx + (py - ay) * dy) / lengthSquared, 0, 1);
        const distance = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
        const value = strokeCoverage(distance, radius, action.hardness);
        if (value === 0) continue;
        const offset = (y - box.top) * box.width + x - box.left;
        if (value > coverage[offset]) coverage[offset] = value;
      }
    }
  }
}

function rasterizeRectangle(action, box, coverage) {
  const { x, y, width, height } = action.rect;
  const right = x + width;
  const bottom = y + height;
  const feather = action.feather;
  for (let row = 0; row < box.height; row += 1) {
    const py = box.top + row + 0.5;
    for (let column = 0; column < box.width; column += 1) {
      const px = box.left + column + 0.5;
      const distance = Math.min(px - x, right - px, py - y, bottom - py);
      const value = feather === 0 ? 255 : Math.round(255 * clamp(distance / feather, 0, 1));
      coverage[row * box.width + column] = value;
    }
  }
}

function updateAlpha(previous, coverage, opacity, mode) {
  const strength = (coverage / 255) * opacity;
  if (mode === "erase") return Math.round(previous * (1 - strength));
  return Math.round(previous + (255 - previous) * strength);
}

export function viewportToPixel(point, viewport) {
  validateKeys(point, ["x", "y"], "point");
  validateKeys(viewport, ["scale", "offsetX", "offsetY"], "viewport");
  const x = finiteNumber(point.x, "point.x");
  const y = finiteNumber(point.y, "point.y");
  const scale = finiteNumber(viewport.scale, "viewport.scale", MIN_VIEW_SCALE, MAX_VIEW_SCALE);
  const offsetX = finiteNumber(viewport.offsetX, "viewport.offsetX");
  const offsetY = finiteNumber(viewport.offsetY, "viewport.offsetY");
  const sourceX = Math.floor((x - offsetX) / scale);
  const sourceY = Math.floor((y - offsetY) / scale);
  if (!Number.isSafeInteger(sourceX) || !Number.isSafeInteger(sourceY)) {
    throw new RangeError("viewport mapping is outside safe source pixel coordinates");
  }
  return { x: sourceX + 0.5, y: sourceY + 0.5 };
}

export class SelectionMask {
  #width;
  #height;
  #mask;
  #undoStack = [];
  #redoStack = [];
  #historyBytes = 0;

  constructor(width, height) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
        width > MAX_DIMENSION || height > MAX_DIMENSION || width * height > MAX_PIXELS) {
      throw new RangeError("image dimensions exceed the selection pixel memory limit");
    }
    this.#width = width;
    this.#height = height;
    this.#mask = new Uint8Array(width * height);
  }

  get width() { return this.#width; }
  get height() { return this.#height; }
  toAlphaMask() { return this.#mask.slice(); }

  paintStroke(points, inputOptions = {}) {
    if (!Array.isArray(points) || points.length < 1 || points.length > MAX_POINTS) {
      throw new RangeError(`points must contain 1 to ${MAX_POINTS} entries`);
    }
    const options = validateOptions(inputOptions, ["mode", "size", "opacity", "hardness"], {
      mode: "add", opacity: 1, hardness: 1
    }, "brush options");
    const size = finiteNumber(options.size, "brush size", Number.EPSILON, MAX_BRUSH_SIZE);
    const hardness = finiteNumber(options.hardness, "brush hardness", 0, 1);
    const packedPoints = new Float64Array(points.length * 2);
    for (let index = 0; index < points.length; index += 1) {
      if (!Object.hasOwn(points, index)) throw new TypeError("brush points must not contain empty entries");
      const point = points[index];
      validateKeys(point, ["x", "y"], "brush point");
      packedPoints[index * 2] = finiteNumber(point.x, "brush point.x");
      packedPoints[index * 2 + 1] = finiteNumber(point.y, "brush point.y");
    }
    return this.#apply({ type: "stroke", points: packedPoints, size, hardness, opacity: options.opacity, mode: options.mode });
  }

  paintRectangle(inputRect, inputOptions = {}) {
    validateKeys(inputRect, ["x", "y", "width", "height"], "rectangle");
    const x = finiteNumber(inputRect.x, "rectangle.x");
    const y = finiteNumber(inputRect.y, "rectangle.y");
    const width = finiteNumber(inputRect.width, "rectangle.width", Number.EPSILON, MAX_COORDINATE);
    const height = finiteNumber(inputRect.height, "rectangle.height", Number.EPSILON, MAX_COORDINATE);
    if (!Number.isFinite(x + width) || Math.abs(x + width) > MAX_COORDINATE ||
        !Number.isFinite(y + height) || Math.abs(y + height) > MAX_COORDINATE) {
      throw new RangeError("rectangle edges must stay within the coordinate range");
    }
    const options = validateOptions(inputOptions, ["mode", "opacity", "feather"], {
      mode: "add", opacity: 1, feather: 0
    }, "rectangle options");
    const feather = finiteNumber(options.feather, "rectangle feather", 0, MAX_DIMENSION);
    return this.#apply({
      type: "rectangle",
      rect: { x, y, width, height },
      feather,
      opacity: options.opacity,
      mode: options.mode
    });
  }

  undo() {
    const entry = this.#undoStack.pop();
    if (!entry) return false;
    restoreRegion(this.#mask, this.#width, entry.box, entry.before);
    this.#redoStack.push(entry);
    return true;
  }

  redo() {
    const entry = this.#redoStack.pop();
    if (!entry) return false;
    this.#apply(entry.action, false);
    this.#undoStack.push(entry);
    return true;
  }

  #apply(action, record = true) {
    const box = actionBox(action, this.#width, this.#height);
    if (!box) return false;
    const commandBytes = action.type === "stroke" ? action.points.byteLength : 32;
    const cost = box.area + commandBytes + 256;
    if (record && cost > MAX_HISTORY_BYTES) throw new RangeError("action exceeds selection history memory limit");

    const before = record ? copyRegion(this.#mask, this.#width, box) : null;
    const coverage = new Uint8Array(box.area);
    if (action.type === "stroke") rasterizeStroke(action, box, coverage);
    else rasterizeRectangle(action, box, coverage);

    let changed = false;
    for (let row = 0; row < box.height; row += 1) {
      const maskRow = (box.top + row) * this.#width + box.left;
      const coverageRow = row * box.width;
      for (let column = 0; column < box.width; column += 1) {
        const cover = coverage[coverageRow + column];
        if (cover === 0) continue;
        const index = maskRow + column;
        const next = updateAlpha(this.#mask[index], cover, action.opacity, action.mode);
        if (next !== this.#mask[index]) {
          this.#mask[index] = next;
          changed = true;
        }
      }
    }
    if (!record || !changed) return changed;

    this.#clearRedo();
    const entry = { action, box, before, cost };
    let dropCount = 0;
    while (dropCount < this.#undoStack.length && this.#historyBytes + cost > MAX_HISTORY_BYTES) {
      this.#historyBytes -= this.#undoStack[dropCount].cost;
      dropCount += 1;
    }
    if (dropCount > 0) this.#undoStack.splice(0, dropCount);
    this.#undoStack.push(entry);
    this.#historyBytes += cost;
    return true;
  }

  #clearRedo() {
    for (const entry of this.#redoStack) this.#historyBytes -= entry.cost;
    this.#redoStack.length = 0;
  }
}

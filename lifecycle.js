export class PropertyPatchSet {
  constructor() {
    this._patches = [];
  }

  patch(target, property, replacement) {
    const hadOwnProperty = Object.prototype.hasOwnProperty.call(
      target,
      property,
    );
    const descriptor = hadOwnProperty
      ? Object.getOwnPropertyDescriptor(target, property)
      : null;

    target[property] = replacement;
    this._patches.push({
      target,
      property,
      replacement,
      hadOwnProperty,
      descriptor,
    });
    return replacement;
  }

  restore() {
    const errors = [];
    for (let idx = this._patches.length - 1; idx >= 0; idx--) {
      const patch = this._patches[idx];
      try {
        if (patch.target[patch.property] !== patch.replacement) continue;

        if (patch.hadOwnProperty) {
          Object.defineProperty(
            patch.target,
            patch.property,
            patch.descriptor,
          );
        } else {
          delete patch.target[patch.property];
        }
      } catch (err) {
        errors.push(err);
      }
    }
    this._patches = [];
    return errors;
  }
}

export class SignalConnectionSet {
  constructor() {
    this._connections = [];
  }

  connectAll(specifications) {
    try {
      for (const [object, signal, callback] of specifications) {
        const id = object.connect(signal, callback);
        this._connections.push([object, id]);
      }
    } catch (err) {
      this.disconnectAll();
      throw err;
    }
  }

  disconnectAll() {
    const errors = [];
    for (let idx = this._connections.length - 1; idx >= 0; idx--) {
      const [object, id] = this._connections[idx];
      try {
        object.disconnect(id);
      } catch (err) {
        errors.push(err);
      }
    }
    this._connections = [];
    return errors;
  }
}

export function restoreActorBestEffort(actor, originalParent, ownerParent) {
  const errors = [];
  if (!actor || !originalParent) return errors;

  try {
    const currentParent = actor.get_parent();
    if (currentParent && currentParent !== ownerParent) return errors;

    currentParent?.remove_child(actor);
    originalParent.add_child(actor);
  } catch (err) {
    errors.push(err);
  }
  return errors;
}

(() => {
  'use strict';
  function buildTree(nodes) {
    const byId = new Map(nodes.map((node) => [String(node.id), { ...node, children: [] }]));
    const roots = [];
    byId.forEach((node) => {
      const parent = byId.get(String(node.parent_id || ''));
      if (parent) parent.children.push(node);
      else roots.push(node);
    });
    const sortNodes = (list) =>
      list
        .sort((a, b) =>
          String(a.name).localeCompare(String(b.name), undefined, {
            numeric: true,
          }),
        )
        .forEach((node) => sortNodes(node.children));
    sortNodes(roots);
    return roots;
  }

  function create(getNodes) {
    const empty = [];
    let previous;
    let index;
    const paths = new Map();
    function refresh() {
      const nodes = getNodes() || empty;
      if (previous === nodes) return;
      previous = nodes;
      index = new Map();
      for (const node of nodes) {
        const key = String(node.id);
        if (!index.has(key)) index.set(key, node);
      }
      paths.clear();
    }
    function snapshotNodeById(id) {
      refresh();
      return index.get(String(id)) || null;
    }
    function cataloguePathFor(node) {
      refresh();
      const visiting = new Set();
      const chain = [];
      let prefix = '';
      while (node) {
        const key = String(node.id);
        if (paths.has(key)) {
          prefix = paths.get(key);
          break;
        }
        if (visiting.has(key)) {
          prefix = String(node.name);
          break;
        }
        visiting.add(key);
        chain.push(node);
        node = index.get(String(node.parent_id || ''));
      }
      while (chain.length) {
        const part = chain.pop();
        prefix = (prefix ? prefix + ' > ' : '') + part.name;
        paths.set(String(part.id), prefix);
      }
      return prefix;
    }
    function isCoinRestricted(node) {
      if (node.external) return false;
      const seen = new Set();
      while (node && !seen.has(String(node.id))) {
        seen.add(String(node.id));
        if (
          node.kind === 'folder' &&
          (String(node.name).includes('🪙') || node.coin_marked === true)
        )
          return true;
        node = snapshotNodeById(node.parent_id);
      }
      return false;
    }

    return { snapshotNodeById, cataloguePathFor, isCoinRestricted, buildTree };
  }
  window.SmrCatalogue = Object.freeze({ create });
})();

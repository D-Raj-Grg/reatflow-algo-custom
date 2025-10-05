import { getIncomers } from '@xyflow/react';
import { stratify, tree } from 'd3-hierarchy';

const CROSS_DIRECTION_NODE_SPACING = 250;
const CROSS_DIRECTION_NODE_SIBLING_SPACING = { LR: 50, TB: 50 };
const BRANCH_SPACING_MULTIPLIER = 1.3;
const DEFAULT_NODE_SIZE = 66;

const rootNode = {
    id: 'd3-hierarchy-root',
    x: 0,
    y: 0,
    position: { x: 0, y: 0 },
    data: {},
};

const isCrossDirectionNode = (node, edges, direction) => {
    const incoming = edges.find(e => e.target === node.id);
    if (!incoming) return false;

    return direction === 'LR'
        ? incoming.sourceHandle === 'bh'
        : incoming.sourceHandle === 'rh';
};

const getPosition = (x, y, direction) => {
    switch (direction) {
        case 'TB': return { x, y };
        case 'LR': return { x: y, y: x };
        case 'BT': return { x: -x, y: -y };
        case 'RL': return { x: -y, y: x };
        default: return { x, y };
    }
};

const hasCustomPosition = (node, direction) =>
    node?.position?.[direction] ||
    (node.position?.x !== 0 || node.position?.y !== 0);

const positionCrossDirectionNode = (
    node,
    parent,
    siblings,
    index,
    isHorizontal,
    spacing,
    direction
) => {
    const parentW = parent.measured?.width ?? DEFAULT_NODE_SIZE;
    const parentH = parent.measured?.height ?? DEFAULT_NODE_SIZE;
    const nodeW = node.measured?.width ?? DEFAULT_NODE_SIZE;
    const nodeH = node.measured?.height ?? DEFAULT_NODE_SIZE;

    let x = parent.position.x + parentW / 2;
    let y = parent.position.y + parentH / 2;

    if (isHorizontal) {
        y += spacing[1];

        if (siblings.length > 1) {
            const widths = siblings.map(n => n.measured?.width ?? DEFAULT_NODE_SIZE);
            const totalW = widths.reduce((acc, w) => acc + w, 0) + (siblings.length - 1) * spacing[0];
            let cursorX = x - totalW / 2;

            for (let i = 0; i <= index; i++) {
                if (i === index) x = cursorX + widths[i] / 2;
                else cursorX += widths[i] + spacing[0];
            }
        }
    } else {
        x += spacing[0];
        if (siblings.length > 1) {
            const step = nodeH + CROSS_DIRECTION_NODE_SIBLING_SPACING[direction];
            const offset = (index - (siblings.length - 1) / 2) * step;
            y += offset;
        }
    }

    return { x: x - nodeW / 2, y: y - nodeH / 2 };
};

const d3HierarchyLayout = async (nodes, edges, options) => {
    if (!nodes?.length || !edges || !options)
        return { nodes: nodes || [], edges: edges || [] };

    const direction = options.direction || 'TB';
    const isHorizontal = direction === 'RL' || direction === 'LR';
    const spacing = options.spacing || [100, 100];

    const layout = tree().separation((a, b) => {
        const aChildren = a.parent?.children?.length || 0;
        const bChildren = b.parent?.children?.length || 0;
        return aChildren > 1 || bChildren > 1 ? BRANCH_SPACING_MULTIPLIER : 1;
    });

    const groupNodes = nodes.filter(n => n.type === 'aiAgentChildGroup');
    const nonGroupNodes = nodes.filter(n => n.type !== 'aiAgentChildGroup');

    const crossNodes = nonGroupNodes.filter(n => isCrossDirectionNode(n, edges, direction));
    const regularNodes = nonGroupNodes.filter(n => !isCrossDirectionNode(n, edges, direction));
    const regularEdges = edges.filter(e => !crossNodes.some(n => n.id === e.target));

    const maxW = Math.max(...regularNodes.map(n => n.measured?.width || 0), DEFAULT_NODE_SIZE);
    const maxH = Math.max(...regularNodes.map(n => n.measured?.height || 0), DEFAULT_NODE_SIZE);

    layout.nodeSize(
        isHorizontal
            ? [maxH + spacing[1], maxW + spacing[0]]
            : [maxW + spacing[0], maxH + spacing[1]]
    );

    const getParentId = node => {
        if (node.id === rootNode.id) return undefined;
        const incomers = getIncomers(node, regularNodes, regularEdges);
        return incomers[0]?.id || rootNode.id;
    };

    const hierarchy = stratify()
        .id(d => d.id)
        .parentId(getParentId)([rootNode, ...regularNodes]);

    const root = layout(hierarchy);

    // Sort branch node children (YES before NO)
    root.descendants().forEach(node => {
        if (node.children?.length > 1) {
            const isBranch = node.children.some(c => c.id.endsWith('-1') || c.id.endsWith('-0'));
            if (isBranch) {
                node.children.sort((a, b) =>
                    a.id.endsWith('-1') ? -1 : b.id.endsWith('-1') ? 1 : 0
                );
            }
        }
    });

    layout(root); // reapply after sorting
    const layoutMap = new Map(root.descendants().map(d => [d.id, d]));

    const processedRegularNodes = regularNodes.map(node => {
        if (node?.position?.x && node?.position?.y) return node;

        const layoutNode = layoutMap.get(node.id);
        if (!layoutNode) return node;

        const { x, y } = getPosition(layoutNode.x, layoutNode.y, direction);

        return {
            ...node,
            position: {
                x: x - (node.measured?.width ?? 0) / 2,
                y: y - (node.measured?.height ?? 0) / 2,
            },
        };
    });

    const processedCrossNodes = crossNodes.map(node => {
        if (hasCustomPosition(node, direction)) {
            return node.position?.[direction]
                ? { ...node, position: node.position[direction] }
                : node;
        }

        const parentEdge = edges.find(e => e.target === node.id);
        const parentNode = parentEdge &&
            [...processedRegularNodes, ...crossNodes].find(n => n.id === parentEdge.source && n.position);

        if (!parentNode) return node;

        const siblings = edges
            .filter(e => e.source === parentEdge.source)
            .map(e => crossNodes.find(n => n.id === e.target))
            .filter(Boolean)
            .sort((a, b) => {
                if (a.type === 'addAiAgentSourceNode') return 1;
                if (b.type === 'addAiAgentSourceNode') return -1;
                // Sort by the 'order' property, falling back to 0 for older nodes
                return (a.data?.order || 0) - (b.data?.order || 0);
            });

        const index = siblings.findIndex(s => s.id === node.id);
        if (index === -1) return node;

        const nodeSpacing = isHorizontal
            ? [CROSS_DIRECTION_NODE_SIBLING_SPACING[direction], CROSS_DIRECTION_NODE_SPACING]
            : [CROSS_DIRECTION_NODE_SPACING, CROSS_DIRECTION_NODE_SIBLING_SPACING[direction]];

        return {
            ...node,
            position: positionCrossDirectionNode(node, parentNode, siblings, index, isHorizontal, nodeSpacing, direction),
        };
    });

    const processedGroupNodes = groupNodes.map(groupNode => {
        const parentId = groupNode.data.parentAiAgentId;
        const children = processedCrossNodes.filter(
            n => ['aiAgentSourceNode', 'addAiAgentSourceNode'].includes(n.type) &&
                n.data.parentId === parentId
        );

        if (!children.length) return groupNode;

        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        const offsetW = isHorizontal ? 0 : 180;
        const offsetH = isHorizontal ? 120 : 0;
        const offsetY = isHorizontal ? 40 : 10;

        children.forEach(n => {
            const x = n.position?.x || 0;
            const y = (n.position?.y || 0) - offsetY;
            const w = (n.measured?.width || 170) + offsetW;
            const h = (n.measured?.height || 50) + offsetH;

            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x + w);
            maxY = Math.max(maxY, y + h);
        });

        const pad = 30;
        return {
            ...groupNode,
            position: { x: minX - pad, y: minY - pad },
            data: {
                ...groupNode.data,
                width: maxX - minX + 2 * pad,
                height: maxY - minY + 2 * pad,
            },
        };
    });

    return {
        nodes: [...processedGroupNodes, ...processedRegularNodes, ...processedCrossNodes],
        edges,
    };
};

export default d3HierarchyLayout;

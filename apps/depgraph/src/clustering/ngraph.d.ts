/** Minimal typings for ngraph.leiden 0.3 (the package ships none); only what depgraph uses. */
declare module 'ngraph.leiden' {
    import type { Graph } from 'ngraph.graph';

    export interface Clusters {
        getClass(nodeId: string | number): number;
        getCommunities(): Map<number, (string | number)[]>;
        quality(): number;
    }

    export interface LeidenOptions {
        quality?: 'modularity' | 'cpm';
        resolution?: number;
        directed?: boolean;
        randomSeed?: number;
        refine?: boolean;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        linkWeight?: (link: any) => number;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    export function detectClusters(graph: Graph<any, any>, options?: LeidenOptions): Clusters;
}

import { defineComponent, h, onBeforeUnmount, onMounted, ref, type PropType } from 'vue';
import { mount, type GraphStore, type GraphViewOptions, type MountResult } from '@topo-graph/core';

export const GraphCanvas = defineComponent({
  name: 'TopoGraphCanvas',
  props: { store: { type: Object as PropType<GraphStore>, required: true }, options: { type: Object as PropType<GraphViewOptions>, default: () => ({}) } },
  emits: ['ready', 'error'],
  setup(props, { emit, expose }) {
    const host = ref<HTMLElement>(); let mounted: MountResult | undefined;
    onMounted(async () => { try { mounted = await mount(host.value!, props.store, props.options); expose({ api: mounted.api, view: mounted.view }); emit('ready', mounted); } catch (error) { emit('error', error); } });
    onBeforeUnmount(() => mounted?.dispose());
    return () => h('div', { ref: host, style: { width: '100%', height: '100%' } });
  },
});

export default GraphCanvas;

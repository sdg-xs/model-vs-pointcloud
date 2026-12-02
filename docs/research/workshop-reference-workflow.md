# Workshop viewer reference

Inspected repository `champeon492-afk/workshop-scan-bim-viewer` at commit `d7f1bc6f8ba4890d9a95e9de4bdc0869ee6fb35b`, using a read-only shallow Git checkout under `.hemyrso/reference`. Source: [README](https://github.com/champeon492-afk/workshop-scan-bim-viewer/blob/d7f1bc6f8ba4890d9a95e9de4bdc0869ee6fb35b/README.md), [viewer interactions](https://github.com/champeon492-afk/workshop-scan-bim-viewer/blob/d7f1bc6f8ba4890d9a95e9de4bdc0869ee6fb35b/docs/app.js).

The reference is a fixed workshop demonstration with precomputed geometry, scan samples, distance buffers, and statistics. It does not parse arbitrary uploaded IFC/E57 sources. Its full-scan agreement numbers describe a model fitted to that same scan, not independent survey validation. Its bundled reconstructed IFC and tessellation may differ from BIMvsCloud's current local input; its metrics must not be reused as BIMvsCloud measurements.

Adopt interaction patterns through BIMvsCloud's own implementation, keeping the BIMvsCloud design system:

| Pattern | BIMvsCloud integration |
| --- | --- |
| Overlay, Scan, Model modes | Display presets over existing model/cloud visibility controls |
| Interior view and height cut | A visible upper Z cut in project metres, applied equally to model, scan, and measured overlay |
| Category colors and element selection | IFC class groups with searchable navigation, exact GlobalId linkage, selection focus/isolation, and That Open properties |
| Per-element evidence | Summarize measured samples attributed to the selected nearest surface, labelled as sampled proximity evidence |
| Fit and view controls | Fit/F keyboard shortcut, isometric and top view, focus selected element |
| Clear statistical scope | Display modes, clipping, selection and colors never change stored comparison samples, threshold or denominator |

Do not imply feature parity for unsupported data. Station display toggles need retained per-point station identity; RGB preview needs retained colors. Reverse support heatmaps and full-resolution percentages require their own verified computations. Those are outside this iteration. Keep the existing region/voxel/point-cap settings as the explicit analysis scope.

# @ceniy/plumb-powerbi

The Power BI / Fabric adapter: catalog retrieval, DAX compilation, query
execution, and TMDL model editing.

Everything that knows Power BI exists lives here. Queries run as the signed-in
user, so row-level security applies unchanged. Swapping this package is meant to
be the only work required to point the rest at a different warehouse.

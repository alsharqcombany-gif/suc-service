export const dashboardMetricKeys = [
  "vehicles",
  "maintenanceCards",
  "openAlerts",
  "awaitingWorkshop",
  "actionToday",
  "workshopResponse",
] as const;

export type DashboardMetricKey = (typeof dashboardMetricKeys)[number];

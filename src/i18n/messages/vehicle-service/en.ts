import type { VehicleServiceMessages } from "@/i18n/types";

export const vehicleService: VehicleServiceMessages = {
  title: "Periodic service",
  description: "How many kilometres each car has left until its service, by the odometer. Those that need it first.",
  loadError: "Periodic service could not be loaded.",
  states: { due: "Service due now", soon: "Service is near", unset: "Enter the last service", unread: "No odometer reading", ok: "Not needed now" },
  left: "{km} km left until service",
  over: "{km} km past the service",
  dueNow: "The service is due",
  unset: "The last service is not recorded yet",
  unread: "This car's odometer was not recorded on any trip or task yet",
  last: "Last service at {km} km",
  current: "Odometer now {km} km",
  openCard: "Open a maintenance card",
  inHand: "Has an open maintenance card",
  /** The description a card opened from here starts with. */
  cardDescription: "Periodic service (oil and filter change, and a check).",
  record: "Record the last service",
  edit: "Change the last service",
  form: { title: "Last service of {plate}", description: "Type the odometer at the last periodic service. The next one is then counted by itself.", km: "Odometer at the last service (km)", save: "Save", saving: "Saving…", cancel: "Cancel", saved: "The last service was saved." },
  admin: { description: "After how many kilometres every car needs a periodic service, and when the Maintenance Supervisor is told.", interval: "Service every (km)", intervalHint: "From 500 to 100,000 km.", lead: "Remind before it by (km)", leadHint: "One reminder at this distance, and an urgent one when the service is due.", saved: "The distances were saved." },
  feed: { soon: "Service is near for {plate}", soonHint: "{km} km left until the periodic service.", due: "{plate} needs service now", dueHint: "{km} km past its periodic service." },
  errors: {
    invalidKm: "Type the odometer in digits only.",
    aboveCurrent: "The number is higher than the car's odometer now. Check it and type it again.",
    invalidInterval: "Type a distance from 500 to 100,000 km.",
    invalidLead: "The reminder distance must be less than the service distance.",
    notFound: "This car is not one of yours.",
    forbidden: "You do not have permission for this.",
    failed: "Could not save. Try again.",
  },
};

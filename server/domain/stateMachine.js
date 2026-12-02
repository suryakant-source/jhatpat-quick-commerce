'use strict';

// Order statuses, who may move an order between them, and what each step means.
// Actors: customer, store (picker/packer), rider, admin, and system (timers in lifecycle.js).
const STATUSES = [
  'placed',
  'packing',
  'packed',
  'rider_assigned',
  'picked_up',
  'on_the_way',
  'delivered',
  'cancelled',
];

const STATUS_LABELS = {
  placed: 'Placed',
  packing: 'Packing',
  packed: 'Packed',
  rider_assigned: 'Rider assigned',
  picked_up: 'Picked up',
  on_the_way: 'On the way',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

// Why an order ended as cancelled.
const CANCEL_REASONS = [
  'customer_cancelled',
  'store_cancelled',
  'out_of_stock',
  'admin_cancelled',
  'payment_failed',
  'store_timeout',
  'no_rider_found',
];

// Refund statuses. 'none': nothing paid yet. 'not_required': cash on delivery, nothing was
// collected. 'pending': queued for the gateway. 'refunded': gateway confirmed. 'failed': gateway
// refused, needs an admin.
const REFUND_STATUSES = ['none', 'not_required', 'pending', 'refunded', 'failed'];

const TRANSITIONS = [
  { from: 'placed', to: 'packing', actors: ['store', 'admin'] },
  { from: 'placed', to: 'cancelled', actors: ['customer', 'store', 'admin', 'system'] },
  { from: 'packing', to: 'packed', actors: ['store', 'admin'] },
  { from: 'packing', to: 'cancelled', actors: ['customer', 'store', 'admin', 'system'] },
  { from: 'packed', to: 'rider_assigned', actors: ['rider', 'admin'] },
  { from: 'packed', to: 'cancelled', actors: ['store', 'admin', 'system'] },
  { from: 'rider_assigned', to: 'packed', actors: ['rider', 'admin', 'system'] },
  { from: 'rider_assigned', to: 'picked_up', actors: ['rider'] },
  { from: 'rider_assigned', to: 'cancelled', actors: ['admin'] },
  { from: 'picked_up', to: 'on_the_way', actors: ['rider', 'admin'] },
  { from: 'on_the_way', to: 'delivered', actors: ['rider'] },
];

function findTransition(from, to, actor) {
  return TRANSITIONS.find((t) => t.from === from && t.to === to && t.actors.includes(actor)) || null;
}

function nextStatuses(from, actor) {
  return TRANSITIONS.filter((t) => t.from === from && t.actors.includes(actor)).map((t) => t.to);
}

// Customer-facing tracking steps.
const TRACK_STEPS = [
  { key: 'placed', label: 'Placed', statuses: ['placed'] },
  { key: 'packing', label: 'Packing', statuses: ['packing', 'packed', 'rider_assigned'] },
  { key: 'picked_up', label: 'Picked up', statuses: ['picked_up'] },
  { key: 'on_the_way', label: 'On the way', statuses: ['on_the_way'] },
  { key: 'delivered', label: 'Delivered', statuses: ['delivered'] },
];

function trackStepIndex(status) {
  return TRACK_STEPS.findIndex((s) => s.statuses.includes(status));
}

const ACTIVE_STATUSES = ['placed', 'packing', 'packed', 'rider_assigned', 'picked_up', 'on_the_way'];

module.exports = {
  STATUSES,
  STATUS_LABELS,
  CANCEL_REASONS,
  REFUND_STATUSES,
  TRANSITIONS,
  TRACK_STEPS,
  ACTIVE_STATUSES,
  findTransition,
  nextStatuses,
  trackStepIndex,
};

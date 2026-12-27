/**
 * @fileoverview Plain definitions of the market terms and outcome values that answers use.
 * @module data/terms
 */

/** One term and what it means here. */
export interface TermInfo {
  definition: string;
  term: string;
}

/** Market terms first, then the outcome values. */
export const TERMS: readonly TermInfo[] = [
  {
    term: 'price zone',
    definition:
      'An area in which wholesale electricity has one price at a time, because power can be traded inside it without reserving transfer capacity; also called a bidding zone. Most countries are one zone, Italy, Sweden, Norway and Denmark have several, and Germany shares one with Luxembourg.',
  },
  {
    term: 'control area',
    definition:
      'The part of the grid that one transmission system operator runs. In most countries it is the whole country; Germany has four, all in the same price zone.',
  },
  {
    term: 'day-ahead',
    definition:
      'The market for power delivered the next day. In most of Europe one auction around noon Central European time sets the price for every interval of that day.',
  },
  {
    term: 'market day',
    definition:
      'The day a set of day-ahead prices covers, from midnight to midnight Central European time in nearly every zone, so in Finland it starts at 01:00 local time. Cyprus, Great Britain, Moldova and Ukraine use their own midnight.',
  },
  {
    term: 'residual load',
    definition:
      'Electricity demand minus wind and solar output: what other power plants, storage and imports have to cover. In price drivers it is the load forecast minus the wind and solar forecast, and below zero means wind and solar were expected to exceed demand.',
  },
  {
    term: 'net position',
    definition:
      'What an area exports minus what it imports, over all its borders; positive means it is a net exporter. A scheduled net position is what was traded across the borders, which can differ from what physically flowed.',
  },
  {
    term: 'transfer capacity',
    definition:
      'The most power that can be traded from one area to another at a given time while the grid stays secure. It is often lower than the combined rating of the lines, and it drops when a line or cable is out of service.',
  },
  {
    term: 'imbalance',
    definition:
      "The difference between the energy a market party traded and what it really fed into or took from the grid: a surplus is too much energy, a deficit too little. The grid operator evens out the total and settles each party's difference at the imbalance price.",
  },
  {
    term: 'contracted reserves',
    definition:
      'Capacity held available to the grid operator. The price pays for each MW held for one settlement period. A symmetric award covers both directions once. Average means pay-as-bid, Marginal means the marginal price.',
  },
  {
    term: 'ISP',
    definition:
      'Imbalance settlement period. Several procurements can cover the same period, each with its own volume and price.',
  },
  {
    term: 'scheduling area',
    definition:
      'The area (SCA) for which contracted reserves are published. A country can have several.',
  },
  {
    term: 'FCR',
    definition: 'Frequency containment reserve, the first response to a frequency deviation.',
  },
  {
    term: 'aFRR',
    definition: 'Automatic frequency restoration reserve.',
  },
  {
    term: 'mFRR',
    definition: 'Manual frequency restoration reserve.',
  },
  {
    term: 'RR',
    definition: 'Replacement reserve, used to restore or support frequency restoration reserves.',
  },
  {
    term: 'complete',
    definition:
      'Outcome: every interval asked for has a published value. For contracted reserves, all requested files were read and matching rows have both MW and a price.',
  },
  {
    term: 'partial',
    definition:
      'Outcome: some of what was asked for is there and some is not. The coverage entries show which areas and times are missing.',
  },
  {
    term: 'not_yet_published',
    definition:
      "Outcome: there are no values because they aren't due yet. Ask again after the dataset's usual publication time.",
  },
  {
    term: 'missing_upstream',
    definition:
      "Outcome: the values should have been published by now, but the ENTSO-E Transparency Platform doesn't have them. This is a gap in the data, not a zero.",
  },
  {
    term: 'not_reported',
    definition:
      "Outcome: the area doesn't publish this data on the platform, or didn't at that time. The real value is unknown, not zero.",
  },
  {
    term: 'loading',
    definition:
      'Outcome: the server is still fetching files the answer needs, so anything returned so far is incomplete. Repeat the same call to continue.',
  },
];

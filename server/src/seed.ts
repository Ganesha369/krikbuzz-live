import type { Db } from "./db.js";
import type { Team } from "./types.js";
// Invented teams and players. The last six in each list can bowl; the fifth keeps wicket.
export const FALCONS: Team = { name: "Deccan Falcons", short: "DF", players: ["Arjun Velankar", "Rohan Tikekar", "Kabir Lonkar", "Dev Malhar", "Nikhil Bhasin", "Yash Thorat", "Imran Qadri", "Siddharth Pillai", "Varun Deshpande", "Harpreet Sandhu", "Tejas Kulkarni"] };
export const MARINERS: Team = { name: "Malabar Mariners", short: "MM", players: ["Aditya Nambiar", "Farhan Sheikh", "Joel Kurian", "Manav Rathore", "Ishaan Bose", "Karthik Menon", "Ravi Solanki", "Dhruv Chauhan", "Omkar Pawar", "Sanjay Murugan", "Zubin Irani"] };
export async function seedMatches(db: Db) {
  const add = (id: string, title: string, venue: string, status: string, loops: boolean) => db.query(
    `INSERT INTO matches (id, title, venue, status, loops, overs, teams) VALUES ($1,$2,$3,$4,$5,20,$6) ON CONFLICT (id) DO NOTHING`,
    [id, title, venue, status, loops, JSON.stringify([FALCONS, MARINERS])]);
  await add("demo", "Deccan Falcons v Malabar Mariners", "Simulated T20, always live", "live", true);
  await add("final", "Krikbuzz Cup final", "Simulated T20, started by an admin", "upcoming", false);
}

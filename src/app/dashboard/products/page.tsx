import { redirect } from "next/navigation";

/** Products merged into Inventory (one product list, no duplicate feature). */
export default function ProductsPage() {
  redirect("/dashboard/inventory");
}

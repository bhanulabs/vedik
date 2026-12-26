struct Order {
    id: u32,
}

fn total(order: &Order) -> u32 {
    order.id * 10
}

fn main() {
    let order = Order { id: 4 };
    let _ = total(&order);
}

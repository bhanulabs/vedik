from fastapi import FastAPI

app = FastAPI()


def add_tax(cents: int) -> int:
    return cents + cents // 10


def discount(cents: int) -> int:
    return cents - 50


@app.get("/total")
def total(a: int, b: int):
    subtotal = a + b
    final = discount(add_tax(subtotal))
    return {"total": final}

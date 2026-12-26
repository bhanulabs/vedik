from fastapi import APIRouter

router = APIRouter(prefix="/items", tags=["items"])


@router.get("/{item_id}")
def read_item(item_id: int):
    price = item_id * 250
    return {"id": item_id, "price": price}


@router.post("/", status_code=201)
async def create_item(name: str):
    return {"name": name}

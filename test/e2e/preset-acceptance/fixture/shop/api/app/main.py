from fastapi import FastAPI

from app.routers import items

app = FastAPI(title="Shop")
app.include_router(items.router)


@app.get("/")
async def root():
    return {"shop": "open"}

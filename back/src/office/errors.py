"""Content errors contain only stable codes and validated cell coordinates."""


class OfficeContentError(ValueError):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.locations: list[dict] = []

using MatPhone.Business;
using MatPhone.Data;
using MatPhone.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Rendering;

namespace MatPhone.Pages.Admin.Favourites;

/// <summary>The favourites the administration gives to everybody who has not made an own list (the first own change starts it from these).</summary>
public sealed class IndexModel(MpDbContext db, ActivityLogger log) : PageModelBase
{
    [BindProperty]
    public List<FavouriteInput> Input { get; set; } = [];

    public List<SelectListItem> People { get; private set; } = [];

    public List<SelectListItem> Groups { get; private set; } = [];

    public List<string> Categories { get; private set; } = [];

    public int OwnLists { get; private set; }

    public async Task<IActionResult> OnGetAsync()
    {
        Input = await Business.Favourites.EditableAsync(db, Me, null, HttpContext.RequestAborted);
        await PrepareAsync();
        return Page();
    }

    public async Task<IActionResult> OnPostAsync()
    {
        if (ModelState.IsValid)
        {
            var result = await Business.Favourites.SaveAsync(db, Me, null, Input, log, HttpContext.RequestAborted);
            if (result.Ok)
            {
                Flash(L["Favourites.Defaults.Saved"]);
                return RedirectToPage();
            }

            AddErrors(result, "Input");
        }

        await PrepareAsync();
        return Page();
    }

    private async Task PrepareAsync()
    {
        var ct = HttpContext.RequestAborted;
        People = Controls.Choices.Of(await Lookups.UsersAsync(db, Me, ct));
        Groups = Controls.Choices.Of(await Lookups.GroupsAsync(db, Me, ct));
        Categories = await Business.Favourites.CategoriesAsync(db, Me, null, ct);
        OwnLists = await Business.Favourites.OwnListsAsync(db, Me, ct);
        Head(L["Favourites.Defaults"], L["Favourites.Defaults.Intro"], (L["Admin.Settings"], null), (L["Favourites.Defaults"], null));
        ViewData["Width"] = "narrow";
        ViewData["ActiveHref"] = "/Admin/Favourites";
    }
}
